#!/usr/bin/env python3
"""Read-only storefront probes, search visits and payment reconciliation. No real checkout."""
import datetime as dt
import json
import math
import os
import pathlib
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from decimal import Decimal, ROUND_HALF_UP
from html.parser import HTMLParser
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import build_opener, HTTPRedirectHandler, Request

BASE = "https://innerhealth.ru"
CDN_ROBOTS = "https://cdn.innerhealth.ru/robots.txt"
# Inner-CDN → Content and connection → custom robots.txt. Only assets are public to crawlers.
CDN_ASSETS = ("/_next/static/", "/_next/image?", "/uploads/", "/images/", "/hero-portrait.png", "/wholesale/v37/")
ROOT = pathlib.Path(os.environ.get("PROJECT_DIR", "/opt/innerhealth/nextjs-project"))
STATE = pathlib.Path("/var/lib/innerhealth/store-health")
PAGES = ("/", "/catalog", "/catalog/bulony", "/b2b",
         "/product/kontsentrat-govyazhego-buliona-210",
         "/product/kontsentrat-naturalnogo-kurinogo-bulona",
         "/product/korditseps-voennyy-kapsuly",
         "/product/kapsuly-bioyodina-150", "/product/trametes-raznotsvetnyy-kapsuly")
AGENT = "InnerHealth storefront monitor/1.0"

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None

def fetch(url, token=None):
    headers = {"User-Agent": AGENT}
    if token:
        headers["Authorization"] = "OAuth " + token
        headers["Accept"] = "application/json"
    with build_opener(NoRedirect).open(Request(url, headers=headers), timeout=9) as response:
        if response.status != 200:
            raise ValueError("bad status")
        return response.read(4_000_000)

class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.canonical = ""
        self.robots = ""
        self.title = ""
        self.in_title = False
        self.h1 = 0

    def handle_starttag(self, name, attrs):
        d = dict(attrs)
        if name == "meta" and d.get("name") == "robots":
            self.robots += (d.get("content") or "").lower()
        if name == "link" and d.get("rel") == "canonical":
            self.canonical = d.get("href") or ""
        if name == "title":
            self.in_title = True
        if name == "h1":
            self.h1 += 1

    def handle_data(self, data):
        if self.in_title:
            self.title += data

    def handle_endtag(self, name):
        if name == "title":
            self.in_title = False

def check_page(path):
    page = Page()
    page.feed(fetch(BASE + path).decode())
    if path == "/cart":
        return "noindex" in page.robots and "Корзина" in page.title
    return (page.canonical.rstrip("/") == (BASE + path).rstrip("/")
            and "noindex" not in page.robots and page.title.strip() and page.h1 == 1)

def matches_cdn_policy(text):
    # Check the configured single-group policy, including the catch-all block.
    rules = []
    for raw in text.splitlines():
        line = raw.split("#", 1)[0].strip()
        if line:
            key, _, value = line.partition(":")
            rules.append((key.strip().lower(), value.strip()))
    return (rules[:1] == [("user-agent", "*")] and
            set(rules[1:]) == {("disallow", "/"), *(("allow", path) for path in CDN_ASSETS)})

def probe(pages, issues):
    try:
        if not matches_cdn_policy(fetch(CDN_ROBOTS).decode("utf-8-sig")):
            issues.append("cdn_robots_changed")
    except Exception:
        issues.append("cdn_robots_unavailable")
    try:
        root = ET.fromstring(fetch(BASE + "/sitemap.xml"))
        locations = {loc.text for loc in root.findall("./{*}url/{*}loc")}
        if any(BASE + path not in locations and (path != "/" or BASE not in locations) for path in PAGES):
            issues.append("missing_key_url")
        if any(not u or (u != BASE and not u.startswith(BASE + "/")) or "?" in u for u in locations):
            issues.append("sitemap_origin_or_filter")
        pages["sitemap_urls"] = len(locations)
        robots = fetch(BASE + "/robots.txt").decode()
        if BASE + "/sitemap.xml" not in robots or re.search(r"(?im)^disallow:\s*/[ \t]*$", robots):
            issues.append("robots")
    except Exception:
        issues.append("sitemap_or_robots_unavailable")
    for path in (*PAGES, "/cart"):
        try:
            if not check_page(path):
                issues.append("metadata:" + path)
        except Exception:
            issues.append("unavailable:" + path)

def db(sql):
    # Never copy customer data, query strings or identifiers to the on-disk snapshots.
    cmd = ["docker", "compose", "exec", "-T", "db", "sh", "-ec",
           'psql -qXAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"']
    return json.loads(subprocess.run(cmd, cwd=ROOT, timeout=25, text=True, check=True, capture_output=True,
        input="BEGIN READ ONLY; SET LOCAL statement_timeout='12s'; SET LOCAL timezone='UTC';\n" + sql + ";\nROLLBACK;").stdout)

SQL = """
WITH visits AS (
  SELECT visit, min("occurredAt") AS first_seen,
    (array_agg(channel ORDER BY "occurredAt"))[1] AS channel,
    bool_or(step='CART_DRAWER_OPEN') AS drawer,
    bool_or(step='CART_DRAWER_CHECKOUT') AS continued,
    bool_or(step='CART_DRAWER_CLOSE') AS closed
  FROM "SalesTouch" WHERE brand='inner' AND "occurredAt" >= now()-interval '56 days'
  GROUP BY visit HAVING NOT bool_or("isBot")
), orders AS (
  SELECT o.*, p.state, p."confirmedAt", p."capturedAt", p.total AS snapshot_total, p."claimedAt"
  FROM "Order" o LEFT JOIN "StorePurchase" p ON p."orderId"=o.id
  WHERE o.brand='inner' AND o."deletedAt" IS NULL AND o."yookassaPaymentId" IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM "YcpCheckout" y WHERE y."orderId"=o.id)
    AND (o."createdAt" >= now()-interval '56 days' OR p."confirmedAt" >= now()-interval '56 days')
), periods AS (
  SELECT CASE WHEN first_seen >= now()-interval '28 days' THEN 'last_28d' ELSE 'prior_28d' END period,
    v.visit, channel, count(o.id) AS paid, coalesce(sum(o.total),0) AS amount
  FROM visits v LEFT JOIN orders o ON o."analyticsVisitId"=v.visit AND o.status IN ('paid','completed')
  WHERE channel IN ('yandex','google','search') GROUP BY 1,2,3
), organic AS (
  SELECT period, count(*) visits, sum(paid) paid, round(sum(amount)::numeric,2) revenue,
    round((100*sum(amount)/count(*))::numeric,2) revenue_per_100_visits FROM periods GROUP BY period
), problems AS (
  SELECT count(DISTINCT e."checkoutSessionId") FILTER (WHERE e.metadata->>'action' IN
      ('checkout_submit_failed','checkout_submit_error') OR e."eventType" IN ('API_ERROR','PAYMENT_PROVIDER_ERROR')) errors,
    count(DISTINCT e."checkoutSessionId") FILTER (WHERE e.metadata->>'action'='checkout_submit_blocked') blocked,
    count(DISTINCT e."checkoutSessionId") FILTER (WHERE e.metadata->>'action' IN
      ('ozon_quote_failed','manual_tariff_failed','saved_tariff_failed','ozon_points_failed','manual_points_failed')) delivery_errors
  FROM "CheckoutEvent" e JOIN "CheckoutSession" s ON s.id=e."checkoutSessionId"
  WHERE s.brand='inner' AND e."createdAt" >= now()-interval '24 hours'
)
SELECT json_build_object(
  'organic', coalesce((SELECT json_agg(organic) FROM organic),'[]'),
  'tracking_since_utc',(SELECT min(first_seen) FROM visits),
  'drawer_24h', (SELECT json_build_object('opened', count(*) FILTER (WHERE drawer),
    'closed',count(*) FILTER (WHERE closed), 'checkout',count(*) FILTER (WHERE continued))
    FROM visits WHERE first_seen >= now()-interval '24 hours'),
  'checkout_24h',(SELECT row_to_json(problems) FROM problems),
  'payment_review',count(*) FILTER (WHERE status='payment_review'),
  'verified_24h',count(*) FILTER (WHERE "confirmedAt">=now()-interval '24 hours'),
  'paid_amount_24h',coalesce(round(sum(snapshot_total) FILTER (WHERE "confirmedAt">=now()-interval '24 hours')::numeric,2),0),
  'missed_return_24h',count(*) FILTER (WHERE state='browser' AND "confirmedAt" BETWEEN now()-interval '24 hours' AND now()-interval '15 minutes'),
  'browser_claimed_24h',count(*) FILTER (WHERE state='browser_claimed' AND "claimedAt">=now()-interval '24 hours'),
  'transmission_errors', count(*) FILTER (WHERE "confirmedAt">=now()-interval '24 hours' AND
    (state IN ('rejected','uncertain','expired') OR (state IN ('queued','sending') AND "confirmedAt"<now()-interval '20 minutes'))),
  'amount_mismatch', count(*) FILTER (WHERE abs(snapshot_total-total)>0.005),
  'missing_confirmation', count(*) FILTER (WHERE status IN ('paid','completed') AND "confirmedAt" IS NULL AND
    "createdAt" >= (SELECT finished_at FROM "_prisma_migrations" WHERE migration_name='20261229122200_payment_tracking' AND rolled_back_at IS NULL LIMIT 1))
) FROM orders
"""

def oauth(url, token):
    return json.loads(fetch(url, token))

def webmaster(token):
    base = "https://api.webmaster.yandex.net/v4/user"
    uid = int(oauth(base, token)["user_id"])
    indicators = ("TOTAL_SHOWS", "TOTAL_CLICKS", "AVG_SHOW_POSITION")
    # Without date_from/date_to Webmaster returns its latest week.
    query = urlencode({"query_indicator": indicators}, doseq=True)
    url = f"{base}/{uid}/hosts/https:innerhealth.ru:443/search-queries/all/history?{query}"
    data = oauth(url, token)["indicators"]
    history = {key: {} for key in indicators}
    for key in indicators:
        for point in data.get(key, []):
            value = point.get("value")
            if value is None:  # Undefined indicators are not measured zeros.
                continue
            if type(value) not in (int, float) or not math.isfinite(value):
                raise ValueError("invalid indicator")
            day = dt.date.fromisoformat(point["date"][:10])
            history[key][day.isoformat()] = value
    return history

def kopecks(amount):
    if type(amount) not in (int, float) or not math.isfinite(amount) or amount < 0:
        raise ValueError("invalid revenue")
    return int((Decimal(str(amount)) * 100).to_integral_value(rounding=ROUND_HALF_UP))

def reconcile(token):
    # Only closed days. Query IDs locally, never send the internal order list to the reporting API.
    now = dt.datetime.now(dt.timezone(dt.timedelta(hours=3)))
    today = now.date()
    start = today - dt.timedelta(days=8)
    end = today - dt.timedelta(days=2)
    # The API window also covers earlier visit starts and late purchase events.
    # Only the seven closed Moscow payment dates below contribute to the totals.
    query = urlencode(dict(ids="92621260", date1=str(start - dt.timedelta(days=1)), date2=str(today),
                           dimensions="ym:s:purchaseID", metrics="ym:s:ecommercePurchases,ym:s:ecommerceRUBConvertedRevenue",
                           accuracy="full", timezone="+03:00", limit=10000))
    r = oauth("https://api-metrika.yandex.net/stat/v1/data?" + query, token)
    rows = r["data"]
    fresh_through = now - dt.timedelta(seconds=r.get("data_lag", 0))
    if (not isinstance(rows, list) or r.get("sampled") or r.get("total_rows_rounded")
            or r.get("total_rows") != len(rows) or fresh_through.date() <= end):
        raise ValueError("incomplete report")
    purchases = {}
    for row in rows:
        key = row["dimensions"][0]["name"]
        count, revenue = row["metrics"]
        if (not isinstance(key, str) or not key or key in purchases or type(count) not in (int, float)
                or not math.isfinite(count) or count < 0 or count != int(count)):
            raise ValueError("invalid purchase group")
        purchases[key] = count, kopecks(revenue)
    paid = db(f"""
       SELECT coalesce(json_agg(json_build_array(o.id, p.total)),'[]')
       FROM "StorePurchase" p JOIN "Order" o ON o.id=p."orderId"
       WHERE o.brand='inner' AND o."deletedAt" IS NULL AND o.status IN ('paid','completed')
         AND (coalesce(p."capturedAt",p."confirmedAt")+interval '3 hours')::date BETWEEN DATE '{start}' AND DATE '{end}'
    """)
    # Count missing and duplicate transactions separately. Their revenue cannot be
    # compared one-to-one, and opposite per-order errors can cancel in an aggregate.
    missing = repeated = amount_mismatch = store_sum = metrika_sum = 0
    for key, total in paid:
        count, revenue = purchases.get(key, (0, 0))
        if not count:
            missing += 1
        elif count > 1:
            repeated += 1
        else:
            expected = kopecks(total)
            store_sum += expected
            metrika_sum += revenue
            amount_mismatch += expected != revenue
    return dict(start=str(start), end=str(end), confirmed=len(paid), missing=missing, repeated=repeated,
                compared=len(paid) - missing - repeated, amount_mismatch=amount_mismatch,
                store_rub=store_sum / 100, metrika_rub=metrika_sum / 100)

def collect():
    now = dt.datetime.now(dt.timezone.utc)
    report = {"checked_utc": now.isoformat(), "issues": []}
    issues = report["issues"]
    probe(report, issues)
    try:
        stats = report["store"] = db(SQL)
        for key in ("payment_review", "amount_mismatch", "transmission_errors", "missing_confirmation"):
            if stats[key]:
                issues.append(key)
        if stats["checkout_24h"]["errors"] >= 2:
            issues.append("checkout_errors")
        if stats["checkout_24h"]["delivery_errors"] >= 3:
            issues.append("delivery_errors")
        if stats["missed_return_24h"] >= 2:
            issues.append("missing_browser_claims")
    except Exception:
        issues.append("store_read_failed")
    for name, reader in [("webmaster", webmaster), ("metrika", reconcile)]:
        key = name.upper() + "_READ_TOKEN"
        token = os.environ.get(key)
        if not token:
            report[name] = "not_configured"
            continue
        try:
            report[name] = data = reader(token)
            if name == "metrika" and (data["missing"] or data["repeated"] or data["amount_mismatch"]):
                issues.append("metrika_difference")
            if name == "webmaster" and not any(data["TOTAL_SHOWS"].values()):
                issues.append("no_search_impressions" if data["TOTAL_SHOWS"] else "webmaster_no_data")
        except Exception as error:
            # An HTTP exception can include a private URL, user ID or response body.
            if isinstance(error, HTTPError):
                report[name + "_http_status"] = error.code
                error.close()
            issues.append(name + "_read_failed")
    return report

def main():
    os.umask(0o077)
    metrika_only = "--metrika-only" in sys.argv
    if "--save" in sys.argv or metrika_only:
        # Optional read-only tokens live outside the website and cron command line.
        keys = ("METRIKA_READ_TOKEN",) if metrika_only else ("WEBMASTER_READ_TOKEN", "METRIKA_READ_TOKEN")
        config = STATE / "read.env"
        if config.is_file():
            for line in config.read_text().splitlines():
                key, _, value = line.partition("=")
                if key in keys:
                    os.environ[key] = value.strip()
    if metrika_only:
        token = os.environ.get("METRIKA_READ_TOKEN")
        if not token:
            raise SystemExit("metrika_not_configured")
        try:
            print(json.dumps(reconcile(token), indent=2))
        except Exception:
            raise SystemExit("metrika_read_failed") from None
        return
    report = collect()
    if "--save" in sys.argv:
        STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
        # Bounded rolling history, one snapshot per UTC day.
        slot = dt.date.fromisoformat(report["checked_utc"][:10]).toordinal() % 60
        for name in (f"day-{slot:02d}.json", "latest.json"):
            temp = STATE / (name + ".tmp")
            temp.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
            temp.replace(STATE / name)
        subprocess.run(["logger", "-t", "innerhealth-store", "-p",
                        "user.warning" if report["issues"] else "user.info",
                        ",".join(report["issues"]) or "ok"], check=True)
    else:
        print(json.dumps(report, indent=2))

if __name__ == "__main__":
    main()
