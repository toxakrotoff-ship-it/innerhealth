"""Offline checks for the read-only storefront monitor."""
import datetime as dt
import importlib.util
import json
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit


spec = importlib.util.spec_from_file_location("store_health", Path(__file__).with_name("store-health.py"))
health = importlib.util.module_from_spec(spec)
spec.loader.exec_module(health)


class ReportingTransportTest(unittest.TestCase):
    @patch.object(health, "build_opener")
    def test_read_only_oauth_uses_headers_and_does_not_follow_redirects(self, opener):
        response = opener.return_value.open.return_value.__enter__.return_value
        response.status = 200
        response.read.return_value = b'{"user_id": 7}'
        url = "https://api.webmaster.yandex.net/v4/user"
        self.assertEqual(health.oauth(url, "mock-token"), {"user_id": 7})
        self.assertIsNone(opener.call_args.args[0].redirect_request(None, None, 302, "", {}, ""))
        request = opener.return_value.open.call_args.args[0]
        self.assertEqual(request.get_method(), "GET")
        self.assertEqual(request.full_url, url)
        self.assertEqual(request.get_header("Authorization"), "OAuth mock-token")
        self.assertEqual(request.get_header("Accept"), "application/json")


class StoreHealthTest(unittest.TestCase):
    def setUp(self):
        self.enter_patch(patch.dict(health.os.environ, {}, clear=True))
        self.locations = [health.BASE + path for path in health.PAGES]
        self.robots = "Sitemap: " + health.BASE + "/sitemap.xml"
        self.stats = dict(payment_review=0, amount_mismatch=0, transmission_errors=0,
                          missing_confirmation=0, missed_return_24h=1,
                          checkout_24h=dict(errors=1, delivery_errors=2))
        self.enter_patch(patch.object(health, "fetch", side_effect=self.fetch))
        self.oauth = self.enter_patch(patch.object(health, "oauth"))
        self.db = self.enter_patch(patch.object(health, "db", return_value=self.stats))

    def enter_patch(self, mock):
        self.addCleanup(mock.stop)
        return mock.start()

    def fetch(self, url):
        if url == health.CDN_ROBOTS:
            return (b"User-agent: *\nAllow: /_next/static/\nAllow: /_next/image?\nAllow: /uploads/\n"
                    b"Allow: /images/\nAllow: /hero-portrait.png\nAllow: /wholesale/v37/\nDisallow: /\n")
        if url == health.BASE + "/sitemap.xml":
            rows = "".join(f"<url><loc>{loc}</loc></url>" for loc in self.locations)
            return f'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{rows}</urlset>'.encode()
        if url == health.BASE + "/robots.txt":
            return self.robots.encode()
        if url == health.BASE + "/cart":
            return '<title>Корзина</title><meta name="robots" content="noindex,follow">'.encode()
        return f'<title>Store</title><link rel="canonical" href="{url}"><h1>Store</h1>'.encode()

    def test_both_homepage_paths_are_valid_and_below_threshold_counts_are_quiet(self):
        for home in (health.BASE, health.BASE + "/"):
            with self.subTest(home=home):
                self.locations[health.PAGES.index("/")] = home
                report = health.collect()
                self.assertEqual(report["issues"], [])
                self.assertEqual(report["sitemap_urls"], len(health.PAGES))
                self.assertEqual(report["metrika"], "not_configured")
                self.oauth.assert_not_called()

    def test_cdn_stays_open_for_assets_only(self):
        expected = self.fetch(health.CDN_ROBOTS)
        for policy in (b"User-agent: *\nDisallow: /", expected.replace(b"Allow: /_next/image?", b""),
                       expected.replace(b"Disallow: /", b"Allow: /"), expected + b"User-agent: Yandex\nDisallow: /"):
            health.fetch.side_effect = lambda url: policy if url == health.CDN_ROBOTS else self.fetch(url)
            self.assertEqual(health.collect()["issues"], ["cdn_robots_changed"])

    def test_missing_key_url_unsafe_sitemap_and_blocked_robots(self):
        self.locations.remove(health.BASE + "/b2b")
        self.robots += "\nDisallow: /\n"
        for url in (health.BASE + ".example/catalog", health.BASE + "/catalog?q=example"):
            with self.subTest(url=url):
                self.locations.append(url)
                self.assertCountEqual(health.collect()["issues"],
                                      ["missing_key_url", "sitemap_origin_or_filter", "robots"])
                self.locations.pop()

    def test_bad_metadata_and_unavailable_page_are_distinguished(self):
        def broken(url):
            if url == health.BASE + "/catalog":
                raise TimeoutError("not for public report")
            if url == health.BASE + "/cart":
                return "<title>Корзина</title>".encode()
            return self.fetch(url)

        health.fetch.side_effect = broken
        self.assertCountEqual(health.collect()["issues"], ["unavailable:/catalog", "metadata:/cart"])

    def test_payment_checkout_delivery_and_return_alerts_at_threshold(self):
        keys = ("payment_review", "amount_mismatch", "transmission_errors", "missing_confirmation")
        self.stats.update(dict.fromkeys(keys, 1))
        self.stats.update(missed_return_24h=2, checkout_24h=dict(errors=2, delivery_errors=3))
        self.assertCountEqual(health.collect()["issues"],
                              [*keys, "checkout_errors", "delivery_errors", "missing_browser_claims"])

    def test_missing_and_repeated_counts_do_not_disclose_purchase_ids(self):
        health.os.environ["METRIKA_READ_TOKEN"] = "mock-token"
        self.db.side_effect = [self.stats, [["paid-once", 90.01], ["paid-missing", 120], ["paid-repeat", 10]]]
        self.oauth.return_value = {
            "total_rows": 3,
            "data": [{"dimensions": [{"name": key}], "metrics": [count, amount]}
                     for key, count, amount in (("paid-once", 1, 90.01), ("paid-repeat", 3, 30), ("out-of-window", 4, 55))],
        }
        report = health.collect()
        self.assertEqual(report["issues"], ["metrika_difference"])
        result = report["metrika"]
        self.assertEqual((result["confirmed"], result["missing"], result["repeated"]), (3, 1, 1))
        self.assertEqual(result["amount_mismatch"], 0)
        self.assertEqual((result["compared"], result["store_rub"], result["metrika_rub"]), (1, 90.01, 90.01))
        for private in ("paid-once", "paid-missing", "paid-repeat", "out-of-window", "mock-token"):
            self.assertNotIn(private, json.dumps(report))
            self.assertNotIn(private, self.oauth.call_args.args[0])

    def test_amounts_are_compared_per_purchase_to_the_kopeck_even_if_totals_match(self):
        health.os.environ["METRIKA_READ_TOKEN"] = "mock-token"
        self.db.side_effect = [self.stats, [["one", 10.01], ["two", 20.02], ["three", 30.03]]]
        self.oauth.return_value = {
            "total_rows": 3,
            "data": [{"dimensions": [{"name": key}], "metrics": [1, amount]}
                     for key, amount in (("two", 20.03), ("one", 10), ("three", 30.029999999999998))],
        }
        report = health.collect()
        self.assertEqual(report["issues"], ["metrika_difference"])
        result = report["metrika"]
        self.assertEqual((result["missing"], result["repeated"], result["amount_mismatch"]), (0, 0, 2))
        self.assertEqual((result["compared"], result["store_rub"], result["metrika_rub"]), (3, 60.06, 60.06))

    def test_bad_or_absent_revenue_is_not_a_zero_or_a_missing_order(self):
        for metrics in ([1], [1, None], [1, True], [1, "100"], [1, float("nan")], [1, float("inf")], [1, -1]):
            with self.subTest(metrics=metrics):
                self.oauth.return_value = {"total_rows": 1, "data": [{"dimensions": [{"name": "one"}], "metrics": metrics}]}
                with self.assertRaises(ValueError):
                    health.reconcile("mock-token")
                self.db.assert_not_called()

    def test_metrika_only_reads_without_saving_or_running_other_probes(self):
        self.db.return_value = [["paid-once", 15]]
        self.oauth.return_value = {"total_rows": 1, "data": [{"dimensions": [{"name": "paid-once"}], "metrics": [1, 15]}]}
        with patch.object(health.sys, "argv", ["script", "--metrika-only"]), \
                patch.object(health, "STATE") as state, patch.object(health.subprocess, "run") as launch, \
                patch("builtins.print") as output:
            state.__truediv__.return_value.read_text.return_value = "METRIKA_READ_TOKEN=mock-token"
            health.main()
            self.assertEqual(json.loads(output.call_args.args[0])["compared"], 1)
            self.assertNotIn("paid-once", output.call_args.args[0])
            self.assertNotIn("mock-token", output.call_args.args[0])
            self.oauth.assert_called_once()
            self.assertEqual(self.oauth.call_args.args[1], "mock-token")
            health.fetch.assert_not_called()
            state.mkdir.assert_not_called()
            launch.assert_not_called()

    def test_partial_or_sampled_report_cannot_count_as_missing_purchases(self):
        health.os.environ["METRIKA_READ_TOKEN"] = "mock-token"
        for report in ({"sampled": True, "total_rows": 0}, {"total_rows": 2}, {},
                       {"total_rows": 0, "total_rows_rounded": True},
                       {"total_rows": 0, "data_lag": 3 * 86400},
                       {"total_rows": 1, "data": [{"dimensions": [{"name": None}], "metrics": [1, 1]}]},
                       {"total_rows": 1, "data": [{"dimensions": [{"name": "order"}], "metrics": [None, 1]}]}):
            with self.subTest(report=report):
                self.db.reset_mock()
                self.oauth.return_value = {"data": [], **report}
                self.db.side_effect = [self.stats, ["order"]]
                result = health.collect()
                self.assertEqual(result["issues"], ["metrika_read_failed"])
                self.assertNotIn("metrika", result)
                self.db.assert_called_once_with(health.SQL)

    def test_metrika_matches_seven_closed_moscow_days_and_allows_late_events(self):
        # Moscow has already crossed into January while UTC still shows December.
        class Clock(dt.datetime):
            @classmethod
            def now(cls, tz):
                return cls(2026, 12, 31, 21, 1, tzinfo=dt.timezone.utc).astimezone(tz)

        self.db.return_value = [["order", 100]]
        self.oauth.return_value = {"data": [], "total_rows": 0, "sampled": False, "data_lag": 120}
        with patch.object(health.dt, "datetime", Clock):
            result = health.reconcile("mock-token")
        self.assertEqual(result, dict(start="2026-12-24", end="2026-12-30",
                                      confirmed=1, missing=1, repeated=0, compared=0,
                                      store_rub=0, metrika_rub=0, amount_mismatch=0))
        self.assertIn("BETWEEN DATE '2026-12-24' AND DATE '2026-12-30'", self.db.call_args.args[0])
        url = urlsplit(self.oauth.call_args.args[0])
        self.assertEqual((url.netloc, url.path), ("api-metrika.yandex.net", "/stat/v1/data"))
        self.assertEqual(parse_qs(url.query), {
            "date1": ["2026-12-23"], "date2": ["2027-01-01"], "timezone": ["+03:00"],
            "dimensions": ["ym:s:purchaseID"], "metrics": ["ym:s:ecommercePurchases,ym:s:ecommerceRUBConvertedRevenue"],
            "accuracy": ["full"], "ids": ["92621260"], "limit": ["10000"],
        })

    def test_webmaster_weekly_history_uses_repeated_indicators_and_exposes_only_numeric_points(self):
        health.os.environ["WEBMASTER_READ_TOKEN"] = "mock-token"
        day = "2026-12-21T00:00:00.000+03:00"
        self.oauth.side_effect = [
            {"user_id": 42},
            {"indicators": {
                "TOTAL_SHOWS": [{"date": day, "value": 8.0}],
                "TOTAL_CLICKS": [{"date": day, "value": 1.0}],
                "AVG_SHOW_POSITION": [{"date": day, "value": 5.25}],
            }},
        ]
        report = health.collect()
        self.assertEqual(report["issues"], [])
        self.assertEqual(report["webmaster"]["AVG_SHOW_POSITION"], {"2026-12-21": 5.25})
        first, second = self.oauth.call_args_list
        self.assertEqual(first.args[0], "https://api.webmaster.yandex.net/v4/user")
        url = urlsplit(second.args[0])
        self.assertEqual(url.path, "/v4/user/42/hosts/https:innerhealth.ru:443/search-queries/all/history")
        self.assertEqual(parse_qs(url.query), {"query_indicator": ["TOTAL_SHOWS", "TOTAL_CLICKS", "AVG_SHOW_POSITION"]})

    def test_undefined_webmaster_shows_are_not_reported_as_zero(self):
        health.os.environ["WEBMASTER_READ_TOKEN"] = "mock-token"
        for data in ({}, {"TOTAL_SHOWS": []}, {"TOTAL_SHOWS": [{"date": "2026-12-21", "value": None}]}):
            with self.subTest(data=data):
                self.oauth.side_effect = [{"user_id": 42}, {"indicators": data}]
                self.assertEqual(health.collect()["issues"], ["webmaster_no_data"])

    def test_non_numeric_webmaster_data_cannot_reach_snapshots(self):
        health.os.environ["WEBMASTER_READ_TOKEN"] = "mock-token"
        self.oauth.side_effect = [
            {"user_id": 42},
            {"indicators": {"TOTAL_SHOWS": [{"date": "2026-12-21", "value": "private-data"}]}},
        ]
        report = health.collect()
        self.assertEqual(report["issues"], ["webmaster_read_failed"])
        self.assertNotIn("private-data", json.dumps(report))

    def test_http_failures_report_status_without_request_or_personal_details(self):
        health.os.environ.update(WEBMASTER_READ_TOKEN="mock-token", METRIKA_READ_TOKEN="mock-token")
        self.oauth.side_effect = [HTTPError("private-url", status, "private-message", {}, None)
                                  for status in (403, 429)]
        report = health.collect()
        self.assertEqual(report["issues"], ["webmaster_read_failed", "metrika_read_failed"])
        self.assertEqual((report["webmaster_http_status"], report["metrika_http_status"]), (403, 429))
        self.assertNotIn("private-", json.dumps(report))

    def test_search_impressions_and_failures_omit_private_details(self):
        health.os.environ["WEBMASTER_READ_TOKEN"] = "mock-token"
        self.oauth.side_effect = [
            {"user_id": 123456789},
            {"indicators": {"TOTAL_SHOWS": [{"date": "2026-12-21", "value": 0}]}},
        ]
        report = health.collect()
        self.assertEqual(report["issues"], ["no_search_impressions"])
        self.assertNotIn("123456789", json.dumps(report))
        self.db.side_effect = self.oauth.side_effect = ValueError("private-order-id")
        report = health.collect()
        self.assertCountEqual(report["issues"], ["store_read_failed", "webmaster_read_failed"])
        self.assertNotIn("private-order-id", json.dumps(report))
