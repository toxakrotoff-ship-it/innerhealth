import copy
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import unf_reconcile as u

A = "12345678-0000-0000-0000-000000000001"
B = "12345678-0000-0000-0000-000000000002"
UNIT = "12345678-0000-0000-0000-000000000003"


def sample():
    product = dict(Ref_Key=A, Description="Товар", Артикул="ABC", Штрихкод="4006381333931",
                   ВидМаркировки="НеМаркируется", ТипНоменклатуры="Запас", КиЗГИСМGTIN="",
                   ЕдиницаИзмерения_Key=UNIT, ИспользоватьХарактеристики=False,
                   ИспользоватьСерииНоменклатуры=False)
    balance = dict(Номенклатура_Key=A, СтруктурнаяЕдиница_Key=u.WAREHOUSE, КоличествоBalance=10)
    inventory = dict(Номенклатура_Key=A, СтруктурнаяЕдиница=u.WAREHOUSE,
                     СтруктурнаяЕдиница_Type="StandardODATA.Catalog_СтруктурныеЕдиницы",
                     ЗаказПокупателя_Key=u.ZERO, ЗаказНаПроизводство_Key=u.ZERO, КоличествоBalance=10)
    return dict(products=[product], physical=[balance], allocated=[inventory],
                units=[dict(Code="796", Ref_Key=UNIT)], warehouse="Склад")


class ReconcileTests(unittest.TestCase):
    def setUp(self):
        self.data = sample()
        self.site = [dict(guid=A, id="one", sku="old", quantity=8, reserved=2, aged=1, review=0,
                          unexported=0, trashed=3, draft=False, preorder=False)]

    def row(self):
        return u.compare(self.data, self.site)[0]

    def test_no_double_subtraction_or_writes(self):
        before = copy.deepcopy(self.site)
        r = self.row()
        self.assertEqual((r["estimated"], r["difference"]), (8, 0))
        self.assertIn("РЕЗЕРВ СТАРШЕ СУТОК", r["flags"])
        self.assertIn("ПРОВЕРИТЬ ВИД МАРКИРОВКИ", r["flags"])
        self.assertEqual(before, self.site)

    def test_historical_orders_are_visible_without_holding_stock(self):
        self.site[0].update(legacy=5, reserved=0, aged=0)
        r = self.row()
        self.assertEqual(r["estimated"], 10)
        self.assertIn("СТАРЫЕ ЗАКАЗЫ БЕЗ РЕЗЕРВА", r["flags"])
        self.assertNotIn("РЕЗЕРВ СТАРШЕ СУТОК", r["flags"])

    def test_overlapping_orders_not_subtracted_twice(self):
        self.data["allocated"][0]["ЗаказПокупателя_Key"] = B
        self.assertIsNone(self.row()["difference"])
        self.site[0]["reserved"] = 0
        self.assertEqual(self.row()["estimated"], 0)

    def test_lots_and_warehouse(self):
        b = self.data["physical"][0]
        self.data["physical"] = [dict(b, КоличествоBalance=4), dict(b, КоличествоBalance=6),
                                 dict(b, СтруктурнаяЕдиница_Key=B)]
        self.assertEqual(self.row()["physical"], 10)
        self.data["allocated"][0]["КоличествоBalance"] = 12
        self.assertIsNone(self.row()["estimated"])

    def test_missing_is_not_zero(self):
        self.data.update(physical=[], allocated=[])
        self.assertIsNone(self.row()["physical"])
        self.assertIsNone(self.row()["difference"])

    def test_new_sku_even_if_same_name_never_links(self):
        self.data["products"].append(dict(self.data["products"][0], Ref_Key=B, Артикул="old"))
        rows = u.compare(self.data, self.site)
        new = rows[1]
        self.assertIsNone(new["site"])
        self.assertIn("НЕТ ПРИВЯЗКИ", new["flags"])
        self.assertEqual(new["candidates"], ["one"])
        self.assertIn("ПРОВЕРИТЬ ШТРИХКОД", new["flags"])
        self.assertNotIn("first_seen", u.compare(self.data, self.site, {"rows": rows})[1])

    def test_bad_catalog_and_unlimited(self):
        self.site[0]["preorder"] = True
        self.assertIsNone(self.row()["estimated"])
        self.site[0].update(preorder=False, quantity=None)
        self.assertIsNone(self.row()["estimated"])
        self.data["products"] *= 2
        with self.assertRaises(u.CheckFailed):
            self.row()

    def test_gtin(self):
        self.assertEqual(u.gtin("4006381333931"), "04006381333931")
        for v in ("4006381333932", "00000000", "no-code", None):
            self.assertIsNone(u.gtin(v))

    def test_incomplete_balance_rejected(self):
        with self.assertRaises(u.CheckFailed):
            u.complete({"value": [], "odata.count": "1"})
        with self.assertRaises(u.CheckFailed):
            u.complete({"value": [], "odata.count": "0", "odata.nextLink": "x"})

    def test_catalog_pagination_and_failed_page(self):
        def get(name, fields, **params):
            if name == "Catalog_СтруктурныеЕдиницы":
                return {"value": [dict(Ref_Key=u.WAREHOUSE, Description="Склад", DeletionMark=False)]}
            if name == "Catalog_КлассификаторЕдиницИзмерения":
                return {"value": self.data["units"]}
            if name == "Catalog_Номенклатура":
                offset = params["$skip"]
                return {"odata.count": "2", "value": self.data["products"][offset:offset+1]}
            return {"value": [], "odata.count": "0"}
        with self.assertRaises(u.CheckFailed):
            u.unf_snapshot(get)
        self.data["products"].append(dict(self.data["products"][0], Ref_Key=B))
        self.assertEqual(len(u.unf_snapshot(get)["products"]), 2)

    def test_snapshot_retention_and_failure(self):
        with tempfile.TemporaryDirectory() as folder, patch("sys.stdout", new=io.StringIO()):
            state = Path(folder)
            with patch.object(u, "STATE", state), patch.object(u, "CREDS", state / "creds"), \
                    patch.object(u, "site_snapshot", return_value=self.site), \
                    patch.object(u, "unf_snapshot", return_value=self.data) as snapshot:
                u.save(u.CREDS, dict(login="test", password="fake"))
                u.run("run")
                u.run("run")
                self.assertEqual(len(list((state / "changes").glob("*.json"))), 1)
                self.assertFalse(json.loads((state / "status.json").read_text())["changed"])
                admin = state / "admin"
                self.assertEqual(sorted(p.name for p in admin.iterdir()), ["latest.json", "status.json"])
                self.assertEqual((admin / "latest.json").stat().st_mode & 0o777, 0o644)
                self.assertNotIn("fake", (admin / "latest.json").read_text())
                self.assertEqual((state / "latest.json").stat().st_mode & 0o777, 0o600)
                u.publish_admin(dict(status="TIMEOUT"))
                self.assertEqual(u.load(admin / "status.json")["status"], "TIMEOUT")
                self.assertEqual(u.load(admin / "latest.json"), u.load(state / "latest.json"))
                latest = (state / "latest.json").read_bytes()
                snapshot.side_effect = u.CheckFailed("INCOMPLETE_REGISTER")
                with self.assertRaises(u.CheckFailed):
                    u.run("run")
                self.assertEqual((state / "latest.json").read_bytes(), latest)

    def test_sql_is_readonly(self):
        self.assertIn("READ ONLY", u.SQL)
        self.assertNotRegex(u.SQL.lower(), r"\b(insert|update|delete|truncate|drop)\b")
        self.assertIn("ycp_on_delivery", u.SQL)
        self.assertIn("ycp_reserved", u.SQL)
        self.assertIn("o.brand='inner'", u.SQL)

    @unittest.skipUnless(os.getenv("UNF_TEST_PG_SOCKET"), "local PostgreSQL socket required")
    def test_real_reservations_sql(self):
        # Test-only rows shadow every production table. No schema, inserts or migrations.
        fixtures = """
        WITH "Product"(id,sku,title,quantity,"isPreorderEnabled","isDraft",brand) AS
        (VALUES ('p','test','Test',8,false,false,'inner'),('s','test','Other',1,false,false,'sprint-power')),
        "OnecProductLink"("productId",brand,"externalId") AS (VALUES ('p','inner','example')),
        "Order"(id,brand,status,"deletedAt","createdAt") AS (VALUES
          (1,'inner','pending',NULL::timestamp,now()-interval '2 days'),
          (2,'inner','ycp_reserved',NULL,now()),
          (3,'inner','ycp_on_delivery',NULL,now()),
          (4,'inner','canceled',NULL,now()),
          (5,'inner','pending',now(),now()),
          (6,'inner','paid',NULL,now()),
          (7,'inner','payment_review',NULL,now()),
          (8,'sprint-power','pending',NULL,now()),
          (9,'inner','paid',NULL,now()),
          (10,'inner','pending',NULL,'2026-07-14 17:34:19+00'),
          (11,'inner','pending',now(),'2026-07-07 09:37:56+00')),
        "OrderItem"("orderId","productId",quantity,"isGift") AS (VALUES
          (1,'p',1,false),(1,'p',2,true),(2,'p',4,false),(3,'p',8,false),
          (4,'p',16,false),(5,'p',32,false),(6,'p',64,false),(7,'p',128,false),
          (8,'p',256,false),(9,'p',512,false),(10,'p',5,false),(11,'p',1,false)),
        "OnecOutboxEvent"(brand,"sourceId","eventType",status) AS (VALUES
          ('inner',6,'ORDER_PAID','PENDING'),('inner',9,'ORDER_PAID','SUCCEEDED')),
        lines AS ("""
        result = subprocess.run(["psql", "-h", os.environ["UNF_TEST_PG_SOCKET"], "-d", "postgres",
                                 "-X", "-qAt", "-v", "ON_ERROR_STOP=1"],
                                input="SET TIME ZONE 'UTC';"+u.SQL.replace("WITH lines AS (", fixtures),
                                text=True, capture_output=True, check=True)
        row, = json.loads(result.stdout)
        self.assertEqual([row[k] for k in ["reserved", "aged", "trashed", "unexported", "review", "legacy"]],
                         [15, 3, 33, 64, 128, 5])
