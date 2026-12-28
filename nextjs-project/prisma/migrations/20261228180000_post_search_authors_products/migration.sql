BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "Post"
  ADD COLUMN "seoTitle" TEXT,
  ADD COLUMN "seoDescription" TEXT,
  ADD COLUMN "seoUpdatedAt" TIMESTAMP(3),
  ADD COLUMN "authorName" TEXT,
  ADD COLUMN "authorRole" TEXT,
  ADD COLUMN "authorUrl" TEXT;

CREATE TABLE "PostProduct" (
  "postId" TEXT NOT NULL REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "productId" TEXT NOT NULL REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "sortOrder" INTEGER NOT NULL,
  CONSTRAINT "PostProduct_pkey" PRIMARY KEY ("postId", "productId")
);
CREATE INDEX "PostProduct_productId_idx" ON "PostProduct"("productId");

-- Preserve the displayed publication dates. Only SEO timestamps change.
UPDATE "Post" AS p
SET "seoTitle" = v.title, "seoDescription" = v.description, "seoUpdatedAt" = now()
FROM (VALUES
  ('zhivoe-obschenie-v-radost',
   'БАД-ЭКСПО в марте 2026 года — итоги выставки',
   'Как прошла выставка БАД-ЭКСПО 19–21 марта 2026 года. Что показали на стенде Inner Health и Sprint Power и о чём говорили с посетителями.'),
  ('chem-bulony-polezny-dlya-kishechnika',
   'Костный бульон и пищеварение — что в составе',
   'Что переходит в бульон при долгой варке костей, как связаны коллаген и желатин и почему в разговоре о пищеварении упоминают аминокислоты.'),
  ('kollagen',
   'Что такое коллаген и в каких продуктах он есть',
   'Почему коллаген называют структурным белком, где он встречается в организме и какие продукты упоминают как источники коллагена в рационе.'),
  ('nutriziolog',
   'Кто такой нутрициолог и как он подбирает рацион',
   'Чем занимается специалист по питанию и что он учитывает при составлении рациона — от возраста и уровня активности до привычек человека.'),
  ('estestvennoe-sredstvo-ot-boley-v-sustavah-1',
   'Суставы и коллаген — как устроена хрящевая ткань',
   'Как устроены суставы, какую роль в них играет коллаген и почему при обсуждении хрящевой ткани отдельно говорят о коллагене II типа.'),
  ('defitsit-belka',
   'Дефицит белка — причины и роль питания',
   'Почему в рационе может не хватать белка, какую роль он играет в организме и какие вопросы стоит учитывать при выборе источников белка.'),
  ('maslenitsa-s-inner-health',
   'Блины с грибной начинкой — идеи на Масленицу',
   'Как разнообразить начинку для домашних блинов и добавить грибной порошок в жульен. Идеи для масленичной недели и обычного завтрака.'),
  ('postimsya-s-inner-health',
   'Постный грибной соус и другие идеи для меню',
   'Как приготовить постный соус с грибами и куда ещё добавить грибной порошок. Идеи для домашнего меню от соусов до кексов и печенья.'),
  ('sozh-vmesto-zozh',
   'СОЖ и ЗОЖ — питание без жёстких ограничений',
   'Как меняется подход к привычкам и питанию в 2026 году. Разбираем, что авторы понимают под СОЖ и как вписать быстрые блюда в рабочий день.'),
  ('kak-spasti-krasotu-kozhi-i-volos-letom',
   'Уход за кожей и волосами летом — роль питания',
   'Солнце, жара, кондиционеры и солёная вода меняют условия для кожи и волос. Разбираем, как с летним уходом связаны питание и коллаген.'),
  ('razgar-tihoy-ohoty',
   'Лисички — сбор, хранение и заготовка грибов',
   'Где растут лисички, почему их бывает трудно заметить и что важно учитывать при хранении и заготовке свежих грибов после сбора.'),
  ('mezhdunarodnaya-vystavka-prodazha-bad-expo',
   'БАД-ЭКСПО в Москве — сентябрь 2026 года',
   'Программа участия Inner Health и Sprint Power в осенней выставке БАД-ЭКСПО. Даты, площадка «ИнфоПространство» и адрес в Москве.'),
  ('belok-v-krovi-odin-iz-vazhneyshih-markerov-resursa-organizma',
   'Общий белок в крови — что показывает анализ',
   'Что измеряют при анализе общего белка сыворотки, зачем рассматривают этот показатель и какие факторы учитывают при его интерпретации.'),
  ('pereklichka-riteyla-spasibo-chto-zhivoy-2026-zakrytyy-netvorking-dlya-liderov-roznitsy',
   '«Перекличка ритейла» 2026 — встреча в декабре',
   'Закрытая встреча владельцев и руководителей розничных компаний от команды ИНТЕРШОП. Формат вечера, темы обсуждения и обмен опытом.'),
  ('superfud-v-udobnoy-formekurinyy-bulon-v-pomosch-shkolnikam-i-ofisnym-rabotnikam',
   'Куриный бульон в порошке для школы и офиса',
   'Как приготовить горячий куриный бульон вне дома. Что представляет собой сухой концентрат и чем он удобен во время перерыва на работе или учёбе.'),
  ('sprint-power-i-inner-health-na-intercharm-2026-priglashaem-na-stend-14a47',
   'InterCHARM 2026 — стенд 14А47 и программа',
   'Inner Health и Sprint Power на выставке InterCHARM 14–17 октября 2026 года. Где расположен стенд и какие продукты вошли в программу презентации.'),
  ('kollagen-posle-40-let-pozdno-nachinat-ili-samoe-vremya',
   'Коллаген после 40 лет — что важно знать',
   'Почему о коллагене часто вспоминают после 40 лет, что происходит с белком при пищеварении и чем отличаются пептиды коллагена.'),
  ('pochemu-voznikaet-vecherniy-golod-7-skrytyh-prichin-i-sposoby-vzyat-appetit-pod-kontrol',
   'Почему вечером хочется есть — 7 причин голода',
   'Как дневной рацион, недосып и стресс связаны с вечерним аппетитом. Семь причин голода и идеи для лёгкого перекуса.'),
  ('chto-takoe-fermentativnyy-gidroliz-i-pochemu-on-vazhen-dlya-vashego-zdorovya',
   'Ферментативный гидролиз белка — как это работает',
   'Что происходит с белком под действием ферментов, как образуются пептиды и где применяют гидролиз при производстве коллагена.'),
  ('kofe-ili-bulon-v-chashke-dlya-perekusa',
   'Кофе или бульон — что выбрать для перекуса',
   'Сравниваем кофе и чашку горячего бульона по калорийности и ощущению сытости. Что учитывать при выборе напитка для дневного перерыва.'),
  ('tykvennyy-sup-s-imbirem',
   'Тыквенный суп с имбирём на бульоне — рецепт',
   'Как запечь тыкву и приготовить суп с имбирём и мускатным орехом. Пропорции на одну порцию, температура запекания и пошаговый рецепт.'),
  ('sol-schitaem-ne-tolko-solonku',
   'Скрытая соль в продуктах — как её учитывать',
   'Сколько источников соли в обычном бутерброде и почему стоит пробовать еду перед тем, как солить. Как добавить вкуса с помощью зелени и специй.'),
  ('ya-luchshe-holodets-poem',
   'Холодец или коллаген — в чём разница',
   'Чем отличается приготовление домашнего холодца и напитка с пептидами коллагена. Сравниваем размер порции и удобство в повседневном рационе.'),
  ('morskoy-govyazhiy-ili-kurinyy-kakoy-kollagen-vybrat-i-za-chto-deystvitelno-stoit-platit',
   'Морской, говяжий или куриный коллаген — как выбрать',
   'Сравниваем источники коллагена, гидролизованную и неденатурированную формы. Какие характеристики стоит искать на этикетке перед покупкой.'),
  ('bulon-kotoryy-bolshe-ne-nuzhno-varit',
   'Сухой бульон — как приготовить и где использовать',
   'Как получить чашку горячего бульона без долгой варки, добавить концентрат в суп или соус и самостоятельно отрегулировать количество соли.'),
  ('pyatyy-vkus',
   'Умами — что такое пятый вкус и где его найти',
   'Что общего у выдержанного сыра, спелых томатов и сушёных грибов. Как созревание и ферментация влияют на вкус умами и как использовать его на кухне.')
) AS v(slug, title, description)
WHERE p.slug = v.slug AND p.published AND p."seoTitle" IS NULL AND p."seoDescription" IS NULL;

-- Match only link attributes. Do not change text nodes or link labels.
UPDATE "Post"
SET content = replace(replace(content::text,
  '"href": "https://innerhealth.ru/peptidy-kostnogo-buliona"', '"href": "https://innerhealth.ru/catalog/bulony"'),
  '"href": "https://innerhealth.ru/gribnaya-kollektsiya"', '"href": "https://innerhealth.ru/catalog/gribnaya-kollekciya"')::jsonb
WHERE slug IN ('maslenitsa-s-inner-health', 'postimsya-s-inner-health', 'sozh-vmesto-zozh')
  AND published;

-- Seed only products already linked by the editor, in first mention order.
INSERT INTO "PostProduct" ("postId", "productId", "sortOrder")
SELECT p.id, item.id, min(link.ord)::integer - 1
FROM "Post" p
CROSS JOIN LATERAL jsonb_path_query(p.content, 'strict $.**.href'::jsonpath, '{}', true)
  WITH ORDINALITY AS link(href, ord)
JOIN "Product" item ON (link.href #>> '{}') IN ('/product/' || item.slug, 'https://innerhealth.ru/product/' || item.slug)
WHERE p."seoUpdatedAt" IS NOT NULL AND NOT item."isDraft" AND item.brand IS DISTINCT FROM 'sprint-power'
GROUP BY p.id, item.id;

COMMIT;
