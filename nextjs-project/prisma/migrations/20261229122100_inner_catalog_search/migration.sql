BEGIN;

-- Preserve editor changes, display fields, descriptions on product pages and the 105 g variant.
-- The layout already appends the brand to titles.
UPDATE "Product" AS p
SET "seoTitle" = v.new_title, "updatedAt" = now()
FROM (VALUES
  ('kontsentrat-govyazhego-buliona-210',
   'Говяжий бульон — сухой концентрат, 210 г',
   'Натуральный концентрированный говяжий бульон в порошке без соли и вкусовых добавок. В упаковке 210 г — 60 порций. Для горячего бульона, супов и соусов.',
   'Сухой говяжий бульон, 210 г — 60 порций'),
  ('kontsentrat-naturalnogo-kurinogo-bulona',
   'Куриный бульон — сухой концентрат, 210 г',
   'Натуральный куриный бульон в порошке для супов и соусов. В упаковке 210 г — 60 порций. На чашку нужно 3,5 г концентрата и 250 мл горячей воды.',
   'Сухой куриный бульон, 210 г — 60 порций'),
  ('korditseps-voennyy-kapsuly',
   'Кордицепс военный — 90 капсул',
   'Мицелий кордицепса военного (Cordyceps militaris) в капсулах без добавления других грибов. Упаковка из 90 капсул рассчитана на 30 дней.',
   'Кордицепс военный — мицелий, 90 капсул'),
  ('trametes-raznotsvetnyy-kapsuly',
   'Траметес разноцветный — 90 капсул',
   'Мицелий траметеса разноцветного (Trametes versicolor) в капсулах. В составе один вид гриба. Упаковка из 90 капсул рассчитана на 30 дней.',
   'Траметес разноцветный — мицелий, 90 капсул')
) AS v(slug, old_title, old_description, new_title)
WHERE p.slug = v.slug AND NOT p."isDraft" AND p.brand = 'inner'
  AND p."seoTitle" = v.old_title AND p."seoDescr" = v.old_description;

UPDATE "Category"
SET "seoTitle" = 'Купить сухой бульон — говяжий и куриный',
    "seoDescription" = 'Говяжий и куриный концентраты в порошке, пептидный куриный костный бульон в стиках. Сравните состав, вес упаковки и количество порций. Доставка по России.',
    "updatedAt" = now()
WHERE slug = 'bulony' AND brand = 'inner' AND "isPublished"
  AND "seoTitle" = 'Купить сухой говяжий и куриный бульон'
  AND "seoDescription" = 'Натуральные сухие куриные и говяжьи бульоны Inner Health. Концентраты и костный бульон в стиках. Состав, характеристики и доставка по России.';

-- Use only known replacements. Never overwrite an existing redirect.
INSERT INTO "Redirect" (id, brand, "sourcePath", destination, "statusCode", "entityType", "updatedAt")
SELECT gen_random_uuid()::text, 'inner', source, destination, 301, 'CUSTOM', now()
FROM (VALUES
  ('/o_nas', '/o-nas'),
  ('/gribnaya_kollektsiya', '/catalog/gribnaya-kollekciya')
) AS v(source, destination)
WHERE (source = '/o_nas' OR EXISTS (
  SELECT 1 FROM "Category" WHERE brand = 'inner' AND slug = 'gribnaya-kollekciya' AND "isPublished"
)) AND NOT EXISTS (
  SELECT 1 FROM "Redirect" r WHERE r.brand = 'inner' AND r."sourcePath" = v.destination
)
ON CONFLICT (brand, "sourcePath") DO NOTHING;

COMMIT;
