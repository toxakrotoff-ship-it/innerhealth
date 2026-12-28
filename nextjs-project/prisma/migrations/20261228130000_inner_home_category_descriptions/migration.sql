-- Use the new defaults only for the previous Inner Health homepage copy.
-- Preserve custom edits, including intentionally empty descriptions.
UPDATE "ContentBlock" AS block
SET "text" = NULL, "updatedAt" = CURRENT_TIMESTAMP
FROM (VALUES
  ('home.directions.item1.description',
   'Горячий напиток и основа для супов, соусов и других привычных блюд - в удобном сухом формате.',
   'Сухие костные и мясные бульоны российского производства для ежедневного рациона и удобного приготовления.'),
  ('home.directions.item2.description',
   'Пептиды коллагена I, II и III типов - в порошке и таблетках.',
   'Пептидный коллаген в понятных форматах с подробной информацией о составе и способе применения.'),
  ('home.directions.item3.description',
   'Ежовик, кордицепс, рейши, траметес и лисички - в порошках и капсулах.',
   'Продукты из ежовика, рейши, кордицепса и других функциональных грибов российского производства.')
) AS copy("key", "previous", "oldDefault")
WHERE block."brand" = 'inner'
  AND block."page" = 'home'
  AND block."type" = 'short'
  AND block."key" = copy."key"
  AND btrim(block."text") IN (copy."previous", copy."oldDefault");
