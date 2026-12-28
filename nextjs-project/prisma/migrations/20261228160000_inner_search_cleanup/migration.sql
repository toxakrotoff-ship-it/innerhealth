BEGIN;

-- The layout appends the brand. Preserve any newer editor revisions.
UPDATE "Category" AS c SET "seoTitle" = v.new_title, "updatedAt" = now()
FROM (VALUES
  ('bulony', 'Натуральные сухие бульоны — купить в Inner Health', 'Купить сухой говяжий и куриный бульон'),
  ('collagen', 'Коллаген и пептиды — купить в Inner Health', 'Купить коллаген и пептиды коллагена'),
  ('gribnaya-kollekciya', 'Функциональные грибы Inner Health — купить', 'Купить функциональные грибы в порошке и капсулах'),
  ('nutrienty', 'Нутриенты Inner Health', 'Нутриенты — Биоферин и Биойодин 150'),
  ('aktsii', 'Акции Inner Health', 'Акции'),
  ('novinki', 'Новинки Inner Health', 'Новинки'),
  ('podarkovye-nabory', 'Подарочные наборы Inner Health', 'Подарочные наборы'),
  ('podarochnie-sertifikaty', 'Подарочные сертификаты Inner Health', 'Подарочные сертификаты')
) AS v(slug, old_title, new_title)
WHERE c.brand = 'inner' AND c.slug = v.slug AND c."seoTitle" = v.old_title;

-- Correct the two imported absolute URLs without losing their admin IDs.
UPDATE "Redirect" r SET "sourcePath" = substr(r."sourcePath", length('/https://innerhealth.ru') + 1),
  "updatedAt" = now()
WHERE r.brand = 'inner' AND r."sourcePath" IN (
  '/https://innerhealth.ru/collagen/tproduct/509169298-815924047541-peptidi-kollagena-multikompleks-i-ii-iii',
  '/https://innerhealth.ru/peptidy-kostnogo-buliona/tproduct/525688871-335234814212-kontsentrat-naturalnogo-kurinogo-bulona'
) AND NOT EXISTS (
  SELECT 1 FROM "Redirect" d WHERE d.brand = r.brand AND '/https://innerhealth.ru' || d."sourcePath" = r."sourcePath"
);

-- Tilda UID distinguishes package sizes even where the legacy slugs are identical.
WITH fixes(source, old_destination) AS (VALUES
  ('/gribnaya-kollektsiya/tproduct/509171900-848150782971-ezhovik-grebenchatii-korditseps-voennii', NULL),
  ('/gribnaya-kollektsiya/tproduct/509171900-756123181671-korditseps-voennii-kapsuli', '/product/ezhovik-grebenchatyy-korditseps-voennyy-kapsuly'),
  ('/peptidy-kostnogo-buliona/tproduct/525688871-531117431322-kontsentrat-naturalnogo-govyazhego-bulon', '/product/kontsentrat-govyazhego-buliona-210'),
  ('/peptidy-kostnogo-buliona/tproduct/525688871-622094436172-kontsentrat-naturalnogo-govyazhego-bulon', '/product/kontsentrat-govyazhego-buliona-105')
)
INSERT INTO "Redirect" AS r (id, brand, "sourcePath", destination, "statusCode", "entityType", "entityId", "updatedAt")
SELECT gen_random_uuid()::text, 'inner', f.source, '/product/' || p.slug, 301, 'PRODUCT', p.id, now()
FROM fixes f JOIN "Product" p ON p."tildaUid" = substring(f.source from 'tproduct/[0-9]+-([0-9]+)-')
WHERE NOT p."isDraft" AND p.slug IS NOT NULL AND p.brand IS DISTINCT FROM 'sprint-power'
ON CONFLICT (brand, "sourcePath") DO UPDATE
SET destination = excluded.destination, "entityId" = excluded."entityId", "entityType" = 'PRODUCT',
    "statusCode" = 301, "updatedAt" = now()
WHERE r.destination = (SELECT old_destination FROM fixes WHERE source = r."sourcePath");

-- Two discontinued mushroom formulations have no exact replacement.
INSERT INTO "Redirect" AS r (id, brand, "sourcePath", destination, "statusCode", "entityType", "updatedAt")
SELECT gen_random_uuid()::text, 'inner', v.source, '/catalog/' || c.slug, 301, 'CUSTOM', now()
FROM (VALUES
  ('/gribnaya-kollektsiya/tproduct/509171900-528572170551-ezhovik-grebenchatii-mitselii-plodovoe-t'),
  ('/gribnaya-kollektsiya/tproduct/509171900-673519517391-ezhovik-grebenchatii-plodovoe-telo')
) AS v(source)
JOIN "Category" c ON c.brand = 'inner' AND c.slug = 'gribnaya-kollekciya' AND c."isPublished"
JOIN "Product" p ON p."tildaUid" = substring(v.source from 'tproduct/[0-9]+-([0-9]+)-') AND p."isDraft"
ON CONFLICT (brand, "sourcePath") DO UPDATE
SET destination = excluded.destination, "entityId" = NULL, "entityType" = 'CUSTOM', "statusCode" = 301, "updatedAt" = now()
WHERE r.destination = '/product/ezhovik-grebenchatyy-plodovoe-telo';

-- Only replace the exact href attribute in these two TipTap documents.
WITH link AS (
  SELECT '"href": "https://innerhealth.ru/peptidy-kostnogo-buliona/tproduct/525688871-622094436172-kontsentrat-naturalnogo-govyazhego-bulon?ysclid=mgdnc17rx7730682473"' AS old_href,
         '"href": "https://innerhealth.ru' || destination || '"' AS new_href
  FROM "Redirect" WHERE brand = 'inner'
    AND "sourcePath" = '/peptidy-kostnogo-buliona/tproduct/525688871-622094436172-kontsentrat-naturalnogo-govyazhego-bulon'
    AND destination = '/product/kontsentrat-govyazhego-buliona-210'
)
UPDATE "Post" SET content = replace(content::text, link.old_href, link.new_href)::jsonb, "updatedAt" = now()
FROM link WHERE slug IN ('chem-bulony-polezny-dlya-kishechnika', 'kofe-ili-bulon-v-chashke-dlya-perekusa')
  AND strpos(content::text, link.old_href) > 0;

UPDATE "Category"
SET "seoDescription" = 'Биойодин 150 и Биоферин в пастилках. В каждой упаковке 90 пастилок. Состав, способ применения и доставка по России.',
    "updatedAt" = now()
WHERE slug = 'nutrienty' AND brand = 'inner'
  AND "seoDescription" = 'Нутриенты Inner Health: биойодин и биоферин в капсулах. Подробные характеристики, состав и доставка по России.';

-- Match both current SEO fields so that concurrent editorial changes win.
-- Keep the display title, description, tabs and social overrides intact.
UPDATE "Product" p
SET "seoTitle" = v.new_title, "seoDescr" = v.new_description, "updatedAt" = now()
FROM (VALUES
  ('kontsentrat-govyazhego-buliona-210', 'a71cc2935731307418208b536b2cbec1',
   'Говяжий бульон — сухой концентрат, 210 г',
   'Натуральный концентрированный говяжий бульон в порошке без соли и вкусовых добавок. В упаковке 210 г — 60 порций. Для горячего бульона, супов и соусов.'),
  ('kontsentrat-govyazhego-buliona-105', 'bd220986a7fc9c717feb5bb5a7b19ad5',
   'Сухой говяжий бульон, 105 г — 30 порций',
   'Компактная упаковка концентрата говяжьего бульона без соли и вкусовых добавок. Из 105 г порошка получается до 6 л бульона. Достаточно добавить горячую воду.'),
  ('kontsentrat-naturalnogo-kurinogo-bulona', '43448b689bb691159ae13bf14c193f87',
   'Куриный бульон — сухой концентрат, 210 г',
   'Натуральный куриный бульон в порошке для супов и соусов. В упаковке 210 г — 60 порций. На чашку нужно 3,5 г концентрата и 250 мл горячей воды.'),
  ('peptidy-kurinogo-kostnogo-bulona', '45d357ced7d4ba0e54357717aa0f9b13',
   'Куриный костный бульон в стиках, 30 × 5 г',
   'Пептиды куриного костного бульона в порционных стиках. Один стик на чашку, 4,75 г белка в порции. В упаковке 30 стиков по 5 г.'),
  ('peptidy-kollagena-ii-tipa', '0d4e2849382f02abeb09513e4f55f7c5',
   'Куриный коллаген II типа с витамином C, 120 таблеток',
   'Пептиды куриного коллагена II типа с витамином C в таблетках. В упаковке 120 таблеток. Состав, способ приёма и документы на продукт.'),
  ('peptidy-kollagena-multikompleks-i-ii-iii-tip-ultrapure', 'dd9df2eec73ca87dc8f05ce6b7e513a5',
   'Пептиды коллагена I, II и III типов Ultra Pure, 90 г',
   'Мультикомплекс Ultra Pure в порошке для приготовления напитка. В составе — гидролизованный куриный коллаген I, II и III типов. Масса нетто 90 г.'),
  ('peptidy-kollagena-multikompleks-i-ii-iii-tip-kapuchino', '285d3f5d024a291a1b44ccf2c91614aa',
   'Пептиды коллагена I, II и III типов «Капучино», 90 г',
   'Куриный коллаген в порошке со вкусом капучино. Мультикомплекс объединяет пептиды коллагена I, II и III типов. В упаковке 90 г.'),
  ('peptidy-kollagena-multikompleks-i-ii-iii-tip-lemonlime', '78b8dc1f256a5aea26f98f8d0a6d55bc',
   'Пептиды коллагена I, II и III типов Lemon Lime, 90 г',
   'Мультикомплекс Lemon Lime со вкусом лимона и лайма. Гидролизованный куриный коллаген трёх типов в порошке для напитка. Масса нетто 90 г.'),
  ('peptidy-kollagena-chernaya-maka', '61271faea0d2fe11d938d5efd4694698',
   'Пептиды коллагена с чёрной перуанской макой, 250 г',
   'Гидролизованный коллаген и чёрная перуанская мака в порошке. Для приготовления напитка смешайте 5 г продукта со 100–150 мл воды. В упаковке 250 г.'),
  ('korditseps-voennyy-kapsuly', '17bb0cb7fbbf524a971b6c896189991a',
   'Кордицепс военный — 90 капсул',
   'Мицелий кордицепса военного (Cordyceps militaris) в капсулах без добавления других грибов. Упаковка из 90 капсул рассчитана на 30 дней.'),
  ('korditseps-voennyy', 'cc07f54f02c6f72fd71492a53953b80d',
   'Кордицепс военный в порошке, 100 г',
   'Порошок мицелия кордицепса военного (Cordyceps militaris). Один гриб в составе. В упаковке 100 г — около 33 порций.'),
  ('ezhovik-grebenchatyy-kapsuly', 'c75e2396ad4b29fa0d6fdb52a5d128dd',
   'Ежовик гребенчатый — 90 капсул',
   'Мицелий ежовика гребенчатого (Hericium erinaceus) в капсулах. Без смеси с другими грибами. В упаковке 90 капсул, вес нетто 45 г.'),
  ('ezhovik-grebenchatyy', '6e2647527522a17a1b109d06e88cab34',
   'Ежовик гребенчатый в порошке, 100 г',
   'Порошок мицелия ежовика гребенчатого (Hericium erinaceus) без добавления других грибов. Упаковка 100 г — около 33 порций по 3 г.'),
  ('ezhovik-grebenchatyy-korditseps-voennyy-kapsuly', 'd02f3ee38b40b4ae926d37b4b0b7ccd1',
   'Ежовик гребенчатый и кордицепс военный, 90 капсул',
   'Два гриба в одной капсуле — ежовик гребенчатый и кордицепс военный. В упаковке 90 капсул на 30 дней. Масса нетто 45 г.'),
  ('ezhovik-grebenchatyy-korditseps-voennyy', '11fa04d97138d7bf1657d03c39b08c99',
   'Ежовик и кордицепс военный в порошке, 100 г',
   'Ежовик гребенчатый и кордицепс военный в равных пропорциях. Готовая смесь двух грибов в порошке. В упаковке 100 г — около 33 порций.'),
  ('reyshi-grib-kapsuly', '17a9ad1197a555ba5036f0769276eaec',
   'Гриб рейши — 90 капсул',
   'Мицелий гриба рейши (Ganoderma lucidum) в капсулах без добавления других грибов. В упаковке 90 капсул, вес нетто 45 г.'),
  ('reyshi-grib', 'e104d274f694c73daaad7b35f4b6bc43',
   'Гриб рейши в порошке, 100 г',
   'Порошок мицелия рейши, также известного как трутовик лакированный (Ganoderma lucidum). В упаковке 100 г — около 33 порций.'),
  ('trametes-raznotsvetnyy-kapsuly', '904c0aebbd70269db2e5963d70ceb070',
   'Траметес разноцветный — 90 капсул',
   'Мицелий траметеса разноцветного (Trametes versicolor) в капсулах. В составе один вид гриба. Упаковка из 90 капсул рассчитана на 30 дней.'),
  ('trametes-raznotsvetnyy', 'a6592cdd3aaac51267eb65dba5e94ae1',
   'Траметес разноцветный в порошке, 100 г',
   'Траметес разноцветный (Trametes versicolor) в виде порошка мицелия без добавления других грибов. В упаковке 100 г — около 33 порций.'),
  ('lisichki-kapsuly', '5ce48a53fed89a22be21b76cc1ea3991',
   'Лисичка жёлтая — 90 капсул',
   'Высушенные и измельчённые плодовые тела лисички жёлтой (Cantharellus cibarius) в капсулах. Цельный гриб без экстракции. В упаковке 90 капсул.'),
  ('kapsuly-bioferina', '99b7882e388402ba516fb344590f7d41',
   'Биоферин с гемовым железом, 90 пастилок',
   'Биоферин — комплексная пищевая добавка с гемовым железом в форме пастилок. В упаковке 90 штук. Состав, способ применения и доставка по России.'),
  ('kapsuly-bioyodina-150', '7f4b820d160f2f02e658e12c55b2c30c',
   'Биойодин 150 — 90 пастилок',
   'Биойодин 150 — комплексная пищевая добавка с ковалентно связанным йодом. В упаковке 90 пастилок. Состав, способ применения и доставка по России.')
) AS v(slug, previous_fields, new_title, new_description)
WHERE p.slug = v.slug AND NOT p."isDraft" AND p.brand IS DISTINCT FROM 'sprint-power'
  AND md5(jsonb_build_array(p."seoTitle", p."seoDescr")::text) = v.previous_fields;

COMMIT;
