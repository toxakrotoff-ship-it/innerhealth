"""Offline checks for the read-only storefront monitor."""
import importlib.util
import json
import unittest
from pathlib import Path
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("store_health", Path(__file__).with_name("store-health.py"))
health = importlib.util.module_from_spec(spec)
spec.loader.exec_module(health)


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
        self.db.side_effect = [self.stats, ["paid-once", "paid-missing", "paid-repeat"]]
        self.oauth.return_value = {
            "total_rows": 3,
            "data": [{"dimensions": [{"name": key}], "metrics": [count]}
                     for key, count in (("paid-once", 1), ("paid-repeat", 3), ("out-of-window", 4))],
        }
        report = health.collect()
        self.assertEqual(report["issues"], ["metrika_difference"])
        result = report["metrika"]
        self.assertEqual((result["confirmed"], result["missing"], result["repeated"]), (3, 1, 1))
        for private in ("paid-once", "paid-missing", "paid-repeat", "out-of-window", "mock-token"):
            self.assertNotIn(private, json.dumps(report))
            self.assertNotIn(private, self.oauth.call_args.args[0])

    def test_partial_or_sampled_report_cannot_count_as_missing_purchases(self):
        health.os.environ["METRIKA_READ_TOKEN"] = "mock-token"
        for report in ({"sampled": True, "data": []}, {"total_rows": 2, "data": []}):
            with self.subTest(report=report):
                self.db.reset_mock()
                self.oauth.return_value = report
                result = health.collect()
                self.assertEqual(result["issues"], ["metrika_read_failed"])
                self.assertNotIn("metrika", result)
                self.db.assert_called_once_with(health.SQL)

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
