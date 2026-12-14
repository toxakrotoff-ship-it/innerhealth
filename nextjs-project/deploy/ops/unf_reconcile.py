#!/usr/bin/env python3
"""Inner Health / УНФ ИП. Только GET в 1С и один снимок PostgreSQL READ ONLY."""
import argparse
import base64
from collections import Counter, defaultdict
from datetime import datetime, timezone
import fcntl
import getpass
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler, Request
from uuid import UUID

BASE = "https://msk1.1cfresh.com/a/sbm/3937806/odata/standard.odata/"
WAREHOUSE = "4de944a0-2440-11f1-9668-fa163e16ae58"
ZERO = str(UUID(int=0))
STATE = Path.home() / ".local/state/innerhealth-unf"
CREDS = STATE / "credentials.json"
APP = "/opt/innerhealth/nextjs-project"
LIMIT = 10000
SQL = """
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '12s';
WITH lines AS (
 SELECT i."productId", i.quantity, o.status, o."deletedAt" IS NOT NULL AS trash,
        o."createdAt" < (now() AT TIME ZONE 'UTC') - interval '24 hours' AS old,
        -- Before 8a9f530 regular checkout created an order without reserving stock.
        (o.status='pending' AND o."createdAt" < timestamp '2026-08-14 20:15:26') AS legacy,
        o.status IN ('pending','ycp_reserved','ycp_on_delivery') AS holds,
        EXISTS (SELECT 1 FROM "OnecOutboxEvent" e WHERE e.brand='inner'
            AND e."sourceId"=o.id AND e."eventType"='ORDER_PAID'
            AND e.status <> 'SUCCEEDED') AS unsent
 FROM "OrderItem" i JOIN "Order" o ON o.id=i."orderId"
 WHERE o.brand='inner' AND o.status IN
 ('pending','ycp_reserved','ycp_on_delivery','payment_review','paid')
 AND EXISTS (SELECT 1 FROM "OnecProductLink" l
             WHERE l.brand='inner' AND l."productId"=i."productId")
), holds AS (
 SELECT "productId",
   sum(quantity) FILTER (WHERE holds AND NOT legacy AND NOT trash) AS reserved,
   sum(quantity) FILTER (WHERE holds AND NOT legacy AND NOT trash AND old) AS aged,
   sum(quantity) FILTER (WHERE legacy AND NOT trash) AS legacy,
   sum(quantity) FILTER (WHERE holds AND trash) AS trashed,
   sum(quantity) FILTER (WHERE status='paid' AND unsent AND NOT trash) AS unexported,
   sum(quantity) FILTER (WHERE status='payment_review' AND NOT trash) AS review
 FROM lines GROUP BY "productId"
)
SELECT coalesce(json_agg(row_to_json(s)), '[]') FROM (
 SELECT p.id, p.sku, p.title, p.quantity, p."isPreorderEnabled" AS preorder,
        p."isDraft" AS draft, l."externalId" AS guid,
        coalesce(h.reserved,0) AS reserved, coalesce(h.aged,0) AS aged,
        coalesce(h.trashed,0) AS trashed, coalesce(h.unexported,0) AS unexported,
        coalesce(h.legacy,0) AS legacy, coalesce(h.review,0) AS review
 FROM "Product" p LEFT JOIN "OnecProductLink" l ON l."productId"=p.id AND l.brand='inner'
 LEFT JOIN holds h ON h."productId"=p.id
 WHERE p.brand='inner' OR p.brand IS NULL ORDER BY p.id
) s;
COMMIT;
"""


class CheckFailed(Exception):
    pass


def site_snapshot():
    result = subprocess.run([
        "docker", "compose", "exec", "-T", "db", "sh", "-c",
        'exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
    ], input=SQL, cwd=APP, text=True, capture_output=True, timeout=25, check=True)
    rows = json.loads(result.stdout)
    if not rows or not any(p["guid"] for p in rows):
        raise CheckFailed("NO_SITE_LINKS")
    return rows


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def reader(login, password):
    if not login.strip() or ":" in login or not password:
        raise CheckFailed("EMPTY_LOGIN")
    auth = base64.b64encode(f"{login}:{password}".encode()).decode()
    opener = build_opener(ProxyHandler({}), NoRedirect())

    def get(resource, fields, **params):
        query = {"$format": "json", "$select": fields, "$top": LIMIT + 1, **params}
        url = BASE + quote(resource, safe="/()") + "?" + urlencode(query, quote_via=quote, safe="$")
        req = Request(url, headers={"Authorization": "Basic " + auth, "Accept": "application/json"})
        with opener.open(req, timeout=20) as stream:
            body = stream.read(16 * 1024 * 1024 + 1)
        if len(body) > 16 * 1024 * 1024:
            raise CheckFailed("RESPONSE_TOO_LARGE")
        data = json.loads(body.decode("utf-8-sig"))
        if not isinstance(data, dict) or not isinstance(data.get("value"), list) or "odata.error" in data:
            raise CheckFailed("BAD_ODATA_RESPONSE")
        return data
    return get


def complete(data):
    rows = data["value"]
    if (len(rows) > LIMIT or data.get("odata.nextLink") or data.get("@odata.nextLink")
            or str(len(rows)) != str(data.get("odata.count"))):
        raise CheckFailed("INCOMPLETE_REGISTER")
    return rows


def unf_snapshot(get):
    # УНФ отдаёт физический остаток и привязки к заказам в разных регистрах.
    warehouses = get("Catalog_СтруктурныеЕдиницы", "Ref_Key,Description,DeletionMark",
                     **{"$filter": f"Ref_Key eq guid'{WAREHOUSE}'"})["value"]
    if len(warehouses) != 1 or warehouses[0]["Ref_Key"] != WAREHOUSE or warehouses[0]["DeletionMark"]:
        raise CheckFailed("WAREHOUSE_NOT_FOUND")
    units = get("Catalog_КлассификаторЕдиницИзмерения", "Ref_Key,Description,Code",
                **{"$filter": "Code eq '796'"})["value"]
    if not units:
        raise CheckFailed("UNIT_NOT_FOUND")
    products = []
    total = None
    while total is None or len(products) < total:
        page = get("Catalog_Номенклатура",
                   "Ref_Key,Description,Артикул,Штрихкод,ВидМаркировки,ТипНоменклатуры,"
                   "ЕдиницаИзмерения_Key,КиЗГИСМGTIN,ИспользоватьХарактеристики,ИспользоватьСерииНоменклатуры",
                   **{"$filter": "IsFolder eq false and DeletionMark eq false and ТипНоменклатуры eq 'Запас'",
                      "$orderby": "Ref_Key", "$inlinecount": "allpages", "$top": 200, "$skip": len(products)})
        count = int(page["odata.count"])
        if total is None:
            total = count
        if count != total or not 0 < count <= LIMIT or not page["value"]:
            raise CheckFailed("INCOMPLETE_CATALOG")
        products.extend(page["value"])
        if len(products) > total or (len(products) == total and page.get("odata.nextLink")):
            raise CheckFailed("CATALOG_CHANGED")
    physical = complete(get("AccumulationRegister_ЗапасыНаСкладах/Balance()",
                            "Номенклатура_Key,СтруктурнаяЕдиница_Key,КоличествоBalance",
                            **{"$inlinecount": "allpages"}))
    allocated = complete(get("AccumulationRegister_Запасы/Balance()",
                             "СтруктурнаяЕдиница,СтруктурнаяЕдиница_Type,Номенклатура_Key,"
                             "ЗаказПокупателя_Key,ЗаказНаПроизводство_Key,КоличествоBalance",
                             **{"$inlinecount": "allpages"}))
    return dict(products=products, physical=physical, allocated=allocated, units=units,
                warehouse=warehouses[0]["Description"])


def guid(value):
    value = str(UUID(value))
    if value == ZERO:
        raise CheckFailed("EMPTY_GUID")
    return value


def gtin(value):
    if not isinstance(value, str) or not re.fullmatch(r"(?:\d{8}|\d{12,14})", value, re.ASCII):
        return None
    if not int(value) or sum(int(c) * (3 if i % 2 else 1) for i, c in enumerate(value[::-1])) % 10:
        return None
    return value.zfill(14)


def balances(source):
    physical, inventory, reserved = Counter(), Counter(), Counter()
    uncertain = set()
    for kind, totals in [("physical", physical), ("allocated", inventory)]:
        for row in source[kind]:
            warehouse = row["СтруктурнаяЕдиница_Key" if kind == "physical" else "СтруктурнаяЕдиница"]
            if warehouse != WAREHOUSE:
                continue
            key, qty = guid(row["Номенклатура_Key"]), row["КоличествоBalance"]
            if type(qty) not in (int, float) or not float(qty).is_integer() or qty < 0:
                uncertain.add(key)
                continue
            totals[key] += int(qty)
            if kind == "allocated":
                if row["СтруктурнаяЕдиница_Type"] != "StandardODATA.Catalog_СтруктурныеЕдиницы":
                    uncertain.add(key)
                if any(str(UUID(row[field])) != ZERO for field in ("ЗаказПокупателя_Key", "ЗаказНаПроизводство_Key")):
                    reserved[key] += int(qty)
    for key in physical.keys() | inventory.keys():
        if physical[key] != inventory[key]:
            uncertain.add(key)
    return physical, reserved, uncertain


def compare(source, site, previous=None):
    physical, allocated, uncertain = balances(source)
    pieces = {guid(row["Ref_Key"]) for row in source["units"] if row["Code"] == "796"}
    links, sku_matches, catalog = {}, defaultdict(list), {}
    for row in site:
        if row["guid"]:
            key = guid(row["guid"])
            if key in links:
                raise CheckFailed("DUPLICATE_LINK")
            links[key] = row
        if row["sku"]:
            sku_matches[row["sku"]].append(row["id"])
    for item in source["products"]:
        key = guid(item["Ref_Key"])
        if key in catalog or item["ТипНоменклатуры"] != "Запас":
            raise CheckFailed("BAD_CATALOG")
        catalog[key] = item
    if not catalog or not catalog.keys() & links.keys():
        raise CheckFailed("NO_KNOWN_PRODUCTS")
    old = {r["guid"]: r for r in (previous or {}).get("rows", [])}
    rows = []
    codes = Counter(gtin(i["Штрихкод"]) for i in catalog.values())
    skus = Counter(i["Артикул"] for i in catalog.values())
    for key in sorted(catalog.keys() | links.keys() | physical.keys() | uncertain):
        item, product = catalog.get(key), links.get(key)
        flags = []
        result = dict(guid=key, site=product, flags=flags, difference=None, estimated=None,
                      physical=physical[key] if key in physical else None, allocated=allocated[key])
        rows.append(result)
        if not item:
            flags.append("НЕТ В КАТАЛОГЕ УНФ")
            continue
        sku, code, marking = item["Артикул"], gtin(item["Штрихкод"]), item["ВидМаркировки"]
        result.update(title=item["Description"], sku=sku, gtin=code, marking=marking,
                      series=item["ИспользоватьСерииНоменклатуры"])
        if key not in old or "title" not in old[key]:
            result["first_seen"] = True
        if not product:
            flags.append("НЕТ ПРИВЯЗКИ")
            result["candidates"] = sku_matches.get(sku, [])
        if not sku or skus[sku] > 1:
            flags.append("ПУСТОЙ ИЛИ ПОВТОРНЫЙ АРТИКУЛ")
        if not code or codes[code] > 1:
            flags.append("ПРОВЕРИТЬ ШТРИХКОД")
        if item["КиЗГИСМGTIN"] and (not code or gtin(item["КиЗГИСМGTIN"]) != code):
            flags.append("ПРОВЕРИТЬ GTIN")
        if not marking or marking == "НеМаркируется":
            flags.append("ПРОВЕРИТЬ ВИД МАРКИРОВКИ")
        if key in old and "title" in old[key] and old[key].get("gtin") != code:
            flags.append("ИЗМЕНИЛСЯ GTIN")
        if key not in physical:
            flags.append("НЕТ СТРОКИ ОСТАТКА")
        if key in uncertain:
            flags.append("РАСХОЖДЕНИЕ РЕГИСТРОВ ИЛИ НЕЦЕЛЫЙ ОСТАТОК")
        units_ok = item["ЕдиницаИзмерения_Key"] in pieces and not item["ИспользоватьХарактеристики"]
        if not units_ok:
            flags.append("ПРОВЕРИТЬ ЕДИНИЦЫ И ХАРАКТЕРИСТИКИ")
        if not product:
            continue
        if product.get("legacy"):
            flags.append("СТАРЫЕ ЗАКАЗЫ БЕЗ РЕЗЕРВА")
        for field, message in [("aged", "РЕЗЕРВ СТАРШЕ СУТОК"), ("trashed", "ЗАКАЗЫ В КОРЗИНЕ"),
                               ("unexported", "ОПЛАТЫ БЕЗ ПОДТВЕРЖДЕНИЯ 1С"),
                               ("review", "ПРОВЕРИТЬ ОПЛАТУ"), ("draft", "ЧЕРНОВИК")]:
            if product[field]:
                flags.append(message)
        if product["quantity"] is None or product["preorder"]:
            flags.append("НЕТ ЛИМИТА ИЛИ ПРЕДЗАКАЗ")
            continue
        if not units_ok or key in uncertain or key not in physical:
            continue
        # Пересечение заказов двух систем неизвестно. Не вычитаем одну бронь дважды.
        if allocated[key] and product["reserved"]:
            flags.append("СВЕРИТЬ ПЕРЕСЕЧЕНИЕ РЕЗЕРВОВ")
            continue
        available = physical[key] - allocated[key] - product["reserved"]
        result.update(estimated=available, difference=available - product["quantity"])
        if result["difference"]:
            flags.append("РАСХОЖДЕНИЕ")
    return rows


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def save(path, data, mode=0o600):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as handle:
        json.dump(data, handle, ensure_ascii=False, indent=2, allow_nan=False)
        os.fchmod(handle.fileno(), mode)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(handle.name, path)


def publish_admin(status, report=None):
    # Only this directory is mounted read-only by the web container (different UID).
    # Its parent remains private, including credentials and historical snapshots.
    directory = STATE / "admin"
    directory.mkdir(mode=0o700, exist_ok=True)
    directory.chmod(0o755)
    for name, data in (("latest", report), ("status", status)):
        if data is not None:
            save(directory / (name + ".json"), data, mode=0o644)


def render(report):
    print(report["time"], report["source"], report["warehouse"])
    for r in report["rows"]:
        p = r["site"] or {}
        def num(value):
            return "—" if value is None else str(value)
        # Названия и артикулы поступают из внешней системы.
        def safe(value):
            return "".join(c if c.isprintable() else " " for c in num(value))
        print(f'\n{safe(r.get("sku"))} · {safe(r.get("title"))} · {r["guid"]}')
        print(f'  Сайт {safe(p.get("sku"))} · штрихкод в формате GTIN-14 {num(r.get("gtin"))} · '
              f'вид маркировки {safe(r.get("marking"))}')
        print(f'  УНФ {num(r["physical"])} · под заказы УНФ {r["allocated"]} · '
              f'резерв сайта {num(p.get("reserved"))} · из него старше суток {num(p.get("aged"))}')
        print(f'  Оценка {num(r["estimated"])} · на сайте {num(p.get("quantity"))} · '
              f'разница {num(r["difference"])}')
        print(f'  Старые заказы без резерва {num(p.get("legacy"))}')
        print(f'  Отдельно: корзина администратора {num(p.get("trashed"))}, '
              f'оплачено без подтверждения экспорта {num(p.get("unexported"))}, '
              f'проверка оплаты {num(p.get("review"))}')
        if r.get("first_seen"):
            print("  Впервые в этом отчёте")
        if r["flags"]:
            print("  " + " · ".join(r["flags"]))


def load(path):
    return json.loads(path.read_text()) if path.exists() else None


def run(mode):
    if mode == "show":
        status = load(STATE / "status.json")
        if not status:
            status = {"status": "WAITING_FOR_1C_ACCOUNT" if not CREDS.exists() else "NOT_CHECKED"}
        print(json.dumps(status, ensure_ascii=False))
        report = load(STATE / "latest.json") or load(STATE / "preview.json")
        if report:
            render(report)
        return
    if mode == "preview":
        source = json.load(sys.stdin)
        credentials = None
    else:
        if mode == "connect":
            if not sys.stdin.isatty():
                raise CheckFailed("TTY_REQUIRED")
            credentials = {"login": input("Логин отдельной учётки УНФ ИП: ").strip(),
                           "password": getpass.getpass("Пароль (ввод скрыт): ")}
        else:
            if not CREDS.exists():
                raise CheckFailed("WAITING_FOR_1C_ACCOUNT")
            if CREDS.stat().st_mode & 0o077:
                raise CheckFailed("CREDENTIAL_PERMISSIONS")
            credentials = load(CREDS)
        source = unf_snapshot(reader(**credentials))
    old = load(STATE / "latest.json")
    rows = compare(source, site_snapshot(), old or load(STATE / "preview.json"))
    report = dict(time=now(), source="УНФ ИП · OData" if credentials else "Разовая сверка · снимок из браузера",
                  warehouse=source["warehouse"], rows=rows)
    if mode == "preview":
        save(STATE / "preview.json", report)
        render(report)
        return
    if mode == "connect":
        save(CREDS, credentials)
    # История изменений ограничена. Сбой запроса не затирает последний успешный отчёт.
    def stable(data):
        return [{k: v for k, v in r.items() if k != "first_seen"} for r in data["rows"]]
    changed = not old or stable(old) != stable(report)
    if changed:
        history = STATE / "changes"
        history.mkdir(exist_ok=True, mode=0o700)
        save(history / (report["time"] + ".json"), report)
        for file in sorted(history.glob("*.json"))[:-96]:
            file.unlink()
    save(STATE / "latest.json", report)
    status = dict(time=now(), status="OK", changed=changed, rows=len(rows),
                  unlinked=sum(not r["site"] for r in rows), flagged=sum(bool(r["flags"]) for r in rows))
    publish_admin(status, report)
    save(STATE / "status.json", status)
    print(json.dumps(status))
    if mode == "connect":
        render(report)


def enabled():
    result = subprocess.run([
        "docker", "compose", "exec", "-T", "db", "sh", "-c",
        'exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
    ], input="""BEGIN READ ONLY; SET LOCAL statement_timeout = '5s';
        SELECT onec FROM "UnfControl" WHERE id='inner'; COMMIT;""",
        cwd=APP, text=True, capture_output=True, timeout=15, check=True)
    return result.stdout.strip() == "t"


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("show", "connect", "preview", "run"))
    mode = parser.parse_args().mode
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (STATE / "run.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit("BUSY")
        try:
            if mode == "run" and not enabled():
                print("UNF_PAUSED")
                return
            run(mode)
        except Exception as exc:
            error = type(exc).__name__
            if isinstance(exc, HTTPError):
                error = f"ODATA_HTTP_{exc.code}"
            if isinstance(exc, CheckFailed):
                error = str(exc)
            if mode in ("run", "connect"):
                status = dict(time=now(), status=error)
                save(STATE / "status.json", status)
                if mode == "run":
                    publish_admin(status)
            sys.exit(error)


if __name__ == "__main__":
    main()
