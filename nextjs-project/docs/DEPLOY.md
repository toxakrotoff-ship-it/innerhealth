# Подготовка к деплою — Inner Health

По [официальной документации Next.js](https://nextjs.org/docs/app/building-your-application/deploying) и [self-hosting](https://nextjs.org/docs/app/guides/self-hosting).

## Требования

- **Node.js** 24.23+ LTS (см. `.nvmrc` в корне репозитория)
- **PostgreSQL** — БД для Prisma
- Переменные окружения из `.env.example` (скопировать в `.env` или задать в панели хостинга)

## Скрипты (package.json)

| Команда | Назначение |
|--------|------------|
| `npm run dev` | Режим разработки (Turbopack по умолчанию в Next 16) |
| `npm run dev:webpack` | Режим разработки на Webpack (если Turbopack даёт ошибки кэша) |
| `npm run build` | Сборка для продакшена |
| `npm run start` | Запуск продакшен-сервера после `build` |
| `npm run deploy:check` | Линт + сборка (проверка перед деплоем / в CI) |

## Переменные окружения

1. Скопируйте `.env.example` в `.env` или `.env.local` и заполните.
2. **Обязательные для деплоя:**
   - `DATABASE_URL` — строка подключения PostgreSQL
   - `NEXTAUTH_SECRET` — не менее 32 символов (`openssl rand -base64 32`)
   - `NEXTAUTH_URL` — полный URL сайта (например `https://your-domain.com`)
   - `NEXT_PUBLIC_SITE_URL` — то же для sitemap, robots, писем, RSS
   - `NEXT_PUBLIC_YANDEX_VERIFICATION` — (опционально) код верификации из Яндекс.Вебмастера для мета-тега `yandex-verification`
   - `ADMIN_SECRET_PATH` — секретный путь к админке (по умолчанию `admin-panel`)
   - `SETTINGS_ENCRYPTION_KEY` — ключ шифрования настроек в БД

Остальные переменные описаны в `.env.example`.

### Яндекс и ленты

- В **Яндекс.Вебмастере** укажите **регион** сайта (Москва / Россия — по факту работы магазина).
- Один канонический домен: **`NEXT_PUBLIC_SITE_URL`** и **`NEXTAUTH_URL`** должны совпадать с тем, что открывают пользователи (без смеси www / non-www).
- Добавьте ленту **`https://<ваш-домен>/rss.xml`** (новости и статьи из БД, обновление до 10 минут).
- Для подтверждения прав на сайт задайте `NEXT_PUBLIC_YANDEX_VERIFICATION` и пересоберите проект.
- Для целей Метрики (например, пустой поиск в каталоге) задайте **`NEXT_PUBLIC_YM_COUNTER_ID`** и создайте цель с идентификатором **`catalog_search_zero`** в интерфейсе Метрики.

### SEO-хабы

- В админке: **SEO хабы** — страницы вида **`/guides/<slug>`** с текстом (JSON TipTap) и привязкой товаров по slug.
- После публикации URL попадает в **sitemap** и блок «Подборки» на **`/informaciya`**.

### Пустой поиск в каталоге

- События пишутся в таблицу **`CatalogSearchZeroHit`** (API `POST /api/catalog/zero-hit`). Опционально задайте **`ZERO_HIT_RATE_SALT`** для учёта по хешу IP.

### Индексация каталога (фильтры / пагинация)

В Inner Health поиск, фильтры цены, бренда и акций, а также страницы за пределами выдачи получают `noindex, follow`. У каждой непустой страницы обычного каталога свой основной адрес. Параметр `view` исключается из canonical. Если все товары помещаются на одной странице, исключается и `sort`. Для нескольких страниц альтернативная сортировка может изменить набор товаров, поэтому у неё собственный URL и `noindex, follow`.

Пустые разделы Inner Health без опубликованных подкатегорий исключаются из sitemap и получают `noindex, follow`. Для «Акций» учитываются также действующие скидки и подарки. Временно отсутствующий товар остаётся доступным для поиска. В sitemap включена публичная страница `/b2b`.

В Sprint Power сохраняются ограничения на страницы после пятой, пустой поиск и фильтр по нескольким брендам. Правила находятся в `src/lib/catalog-listing-robots.ts` и `src/services/category.service.ts`.

### Core Web Vitals (кратко)

- **LCP:** герой и первая карточка каталога используют `priority` / `fetchPriority` где уместно; крупные блоки ниже сгиба — через `dynamic` (см. главную).
- **CLS:** у баннеров и медиа заданы **`min-height`** или **`aspect-*`** (например галерея товара, бегущая строка Sprint Power).
- **INP:** тяжёлые секции не должны блокировать главный поток; при росте интерактива профилируйте в Chrome Performance / отчёте CrUX.

## Пошаговый деплой (Node.js сервер)

```bash
# 1. Установка зависимостей
npm ci

# 2. Генерация Prisma Client (уже в postinstall)
npm run db:generate

# 3. Миграции БД (на сервере или отдельным шагом)
npm run db:migrate

# 4. Проверка перед деплоем (линт + сборка)
npm run deploy:check

# 5. Сборка
npm run build

# 6. Запуск
npm run start
```

Порт по умолчанию: `3000`. Задать свой: `PORT=4000 npm run start`.

## Standalone (output: 'standalone')

В проекте включён `output: 'standalone'` в `next.config.ts`. После `npm run build` создаётся минимальный образ приложения в `.next/standalone/`.

Запуск в режиме standalone:

```bash
node .next/standalone/server.js
```

Сервер Next.js делает `process.chdir` в каталог `.next/standalone`, поэтому **клиентские чанки** (`/_next/static/...`) и файлы из **`public/`** (например `/images/...`) должны быть доступны относительно этого каталога: `.next/standalone/.next/static` и `.next/standalone/public`. В **`Dockerfile`** это дублируется явным `COPY` из артефактов сборки. Дополнительно в корне образа остаются `/app/public` и `/app/.next/static` для совместимости и скриптов.

Пути к `public/uploads` в коде API разрешаются через **`getProjectRoot()`** (`src/lib/project-root.ts`), чтобы при `cwd === .next/standalone` запись шла в реальный `/app/public/uploads` (совпадает с volume в `docker-compose`).

См. также [Next.js Docker standalone](https://github.com/vercel/next.js/tree/canary/examples/with-docker).

## Несколько инстансов (load balancer)

При запуске нескольких экземпляров за балансировщиком:

1. Задайте **одний и тот же** ключ на всех инстансах (при сборке):
   ```bash
   NEXT_SERVER_ACTIONS_ENCRYPTION_KEY="$(openssl rand -base64 32)" npm run build
   ```
2. Задайте версию деплоя для защиты от version skew при rolling deploy:
   ```bash
   DEPLOYMENT_VERSION="v1.0.0" npm run build
   ```
   Или передайте `DEPLOYMENT_VERSION` в `next.config` через переменную окружения (уже настроено).

### «Server Action … was not found» после Cmd+Shift+R

Жёсткая перезагрузка сбрасывает кэш **браузера**, но не устраняет:

- **Rolling deploy:** HTML и JS с одной версии, а следующий POST Server Action попадает на инстанс со **старой** сборкой (или наоборот). Нужны **один билд на всех нодах**, одинаковые **`NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`** и **`DEPLOYMENT_VERSION`**, либо деплой без одновременной работы разных версий (blue-green).
- **Кэш прокси/CDN на HTML или на `/_next/*`:** отключите кэширование ответов для путей админки. В `next.config.ts` для префикса админки (переменная **`ADMIN_SECRET_PATH`**, по умолчанию **`admin`**) выставляется **`Cache-Control: private, no-store`**; на nginx/Caddy не переопределяйте это на `public`/долгий `max-age`.
- **Реальная причина digest в проде** смотрится в **логах сервера** в момент запроса (в браузере текст обрезан).

## Обратный прокси (nginx)

Рекомендуется держать Next.js за reverse proxy (nginx, Caddy и т.п.) для ограничения размера тела запроса, rate limiting и TLS. Для стриминга отключите буферизацию, например в nginx:

```nginx
proxy_set_header X-Accel-Buffering no;
```

### CDN (Timeweb, ресурс Inner-CDN)

- Ресурс **Inner-CDN** (ID 39715) в Timeweb → Сети → CDN: источник `innerhealth.ru:443`, домен раздачи **`cdn.innerhealth.ru`** (CNAME в reg.ru → `35xzvamvl2.cdn.twcstorage.ru`, сертификат Let's Encrypt во вкладке «SSL-сертификаты» ресурса).
- **Не используйте техдомен `*.cdn.twcstorage.ru`**: в части сетей он режется по SNI (TLS reset), из-за чего 2026-09-24 у пользователей не стартовал JS. Свой поддомен идёт по тому же IP, но проходит.
- Включение: в `.env` на VPS `NEXT_PUBLIC_CDN_URL="https://cdn.innerhealth.ru"` и **пересборка образа** (переменная build-time, передаётся build-arg в `docker-compose.yml`).
- Через CDN идут `/_next/static/*` (`assetPrefix`) и картинки next/image через оптимизатор `/_next/image` (`images.path`: ресайз + webp, считается на origin один раз на размер, дальше кэш CDN — **в CDN обязательно включён учёт query string**, иначе разные картинки/ширины схлопнутся в один ключ). `<Image unoptimized>` и статьи отдают `/uploads/*` через CDN как есть (`toCdnUrl`, `src/lib/cdn.ts`). HTML, API и админка — с origin. Sprint Power использует тот же билд и тот же CDN.
- CSP (`src/proxy.ts`) автоматически разрешает домен CDN в `script-src`/`style-src`/`font-src`.
- Обе витрины сначала запрашивают изображения с CDN. При ошибке `src/lib/cdn-fallback.ts` повторяет запрос с текущего домена витрины, сохраняя путь и параметры размера. Это работает для `img` с `srcset` и для `image href` внутри SVG в оптовом каталоге. Внешние хосты не подменяются.
- Если проверочная картинка CDN тоже недоступна, браузер запоминает сбой на 30 минут (`localStorage.ih_cdn_off`). После истечения срока новая загрузка страницы снова использует CDN.
- Настройки ресурса: CDN-кэш 3600 с, query string учитывать («Все»), CORS `*` (нужно для шрифтов; nginx тоже отдаёт `Access-Control-Allow-Origin: *` для `/_next/static/`).
- Откат: убрать `NEXT_PUBLIC_CDN_URL` и пересобрать. Если на CDN закэшировалась ошибка — «Очистить кэш» в панели ресурса.

### Multi-brand domains (one app, multiple hosts)

For host-based brand routing (e.g. `inner...` + `sprintpower...`) point all domains to one VPS IP and include all of them in TLS cert:

```bash
export CERT_DOMAINS="innerhealth.ru sprintpower.inetrnet.pp.ru"
export CERT_EMAIL="you@example.com"
./deploy/deploy.sh
```

Nginx must forward `Host` and `X-Forwarded-Host` so the app can resolve brand by incoming domain.

Для плашки VPN nginx **обязательно** должен передавать реальный IP клиента (уже настроено в `deploy/nginx/conf.d/default.conf`):

```nginx
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
```

Без этих заголовков GeoIP в приложении не сможет определить страну.

## Плашка «Выключите VPN» (GeoIP)

Плашка показывается посетителям с IP **вне России** (`country !== RU`). Страна определяется в Next.js через пакет **`geoip-lite`** (база внутри npm-зависимости). Отдельные ключи MaxMind, скачивание `.mmdb` и настройка GeoIP в nginx **не нужны**.

### Переменные окружения

| Переменная | По умолчанию | Назначение |
|------------|--------------|------------|
| `VPN_NOTICE_ENABLED` | включено | `false` / `0` / `off` — полностью отключить плашку |
| `VPN_NOTICE_DEV_COUNTRY` | — | Только dev на `localhost`: принудительная страна, напр. `US` |

В `.env` на VPS обычно ничего добавлять не нужно — плашка включена после деплоя.

Чтобы отключить:

```env
VPN_NOTICE_ENABLED=false
```

### Деплой на VPS (Docker)

Из каталога `nextjs-project` на сервере:

```bash
# Обычное обновление (код уже в git, миграции, пересборка app)
./deploy/deploy-quick.sh
```

Скрипт сам:

1. делает `git pull`;
2. собирает образ `app` (в него попадает `geoip-lite`);
3. применяет миграции Prisma;
4. перезапускает `app`, ботов и nginx.

Первый деплой или полная переустановка:

```bash
./deploy/deploy.sh
```

Проверка перед выкладкой с локальной машины (без Docker):

```bash
npm run deploy:check
```

### Проверка после деплоя

1. **С российского IP** (без VPN) — плашки быть не должно.
2. **С VPN на зарубежный выход** — жёлтая полоса вверху: «Для стабильной работы сайта выключите VPN».
3. Кнопка **✕** скрывает плашку; выбор запоминается в `localStorage` (`vpn-notice-dismissed`) в этом браузере.

Проверка логики GeoIP на сервере (в контейнере app):

```bash
docker compose exec app node -e "const g=require('geoip-lite'); console.log(g.lookup('8.8.8.8'));"
# ожидается country: 'US'

docker compose exec app node -e "const g=require('geoip-lite'); console.log(g.lookup('87.250.250.242'));"
# ожидается country: 'RU'
```

### Локальная разработка

В `.env.local`:

```env
VPN_NOTICE_DEV_COUNTRY=US
```

Запуск:

```bash
npm run dev
```

На `localhost` плашка появится без VPN. На продакшене `VPN_NOTICE_DEV_COUNTRY` игнорируется.

### Ограничения

- Определяется **страна IP**, а не факт VPN: выход в РФ — плашки нет; пользователь за рубежом без VPN — плашка есть.
- Точность GeoIP ~95–99%; возможны редкие ошибки у мобильных и корпоративных сетей.
- База `geoip-lite` обновляется при `npm update geoip-lite` и пересборке образа `app`.
- Внутренние IP (`10.x`, `172.16–31.x`, `192.168.x`) не мапятся — плашка не показывается.

### Если плашка не появляется у пользователя с VPN

1. Убедитесь, что VPN выдаёт **не российский** exit IP.
2. Проверьте, что nginx передаёт `X-Forwarded-For` / `X-Real-IP` (см. выше).
3. Убедитесь, что в `.env` нет `VPN_NOTICE_ENABLED=false`.
4. Пользователь мог закрыть плашку ранее — очистить `localStorage` для домена или проверить в режиме инкогнито.

## Если в dev появляются ошибки

- **«Persisting failed» / SST (Turbopack):** удалите `.next` и снова запустите `npm run dev`, либо используйте `npm run dev:webpack`.
- **ENOENT манифестов (routes-manifest и т.д.):** не используйте обёртки вокруг `next dev`; запускайте `npm run dev` или `npm run dev:webpack`. При необходимости очищайте `.next` и перезапускайте.

### Продажи и органический поиск

Установщик `deploy/ops/install-vps-safeguards.sh` обновляет восемь задач root. Четыре ключа фоновых задач он переносит из настроек приложения в файлы с правами 0600 в `/etc/innerhealth/cron/`. После замены ключей нужно пересоздать контейнер приложения и повторить установку. Значения в crontab не записываются.

В 11 минут каждого часа проверяются корзина, индексируемость ключевых URL, sitemap, robots, платежи и ошибки доставки. Вручную проверку можно запустить через `sudo /opt/innerhealth/ops/store-health.py --save`. Итоги без данных покупателей хранятся в `/var/lib/innerhealth/store-health/latest.json` и в 60 сменяемых дневных файлах. Предупреждения доступны через `journalctl -t innerhealth-store`. Отсутствие заказов само по себе не считается сбоем. Для оценки органики сравнивайте два полных 28-дневных периода с учётом даты начала наблюдения. Показатель `browser_claimed` означает выдачу разрешения на клиентскую отправку. Получение события счётчиком проверяется отдельно.

Для автоматической сверки с отчётами настройте `/var/lib/innerhealth/store-health/read.env` (root, 0600). Формат файла — `WEBMASTER_READ_TOKEN=значение` и `METRIKA_READ_TOKEN=значение`, по одному на строку без кавычек. Без них соответствующие разделы показывают `not_configured`. Сверка покупок охватывает семь полных дней с задержкой для обработки данных. При неполном или семплированном ответе счётчика расхождения не рассчитываются.

Токен должен быть выдан аккаунту с доступом к сайту и счётчику. Для отчётов Метрики нужен `metrika:read`. Для отчёта поисковых запросов [Вебмастер](https://yandex.ru/dev/webmaster/doc/ru/tasks/how-to-get-oauth) требует `webmaster:hostinfo` и `webmaster:verify`. Второе разрешение также позволяет добавлять сайты. Монитор выполняет только GET-запросы к отчётам. После изменения прав выпустите новый токен. При обновлении проверяйте оба раздела файла `latest.json` и поле `issues`.

Серверный учёт оплат работает независимо от Метрики. Отправка через Measurement Protocol выключена по умолчанию. Для включения в файле `.env.metrika` с правами 0600 задайте `METRIKA_MP_ENABLED=1` и `METRIKA_MP_TOKEN` счётчика Inner. Docker Compose читает этот дополнительный файл только для `app`. Один пакет содержит цель purchase и транзакцию Ecommerce, выручка указана только в транзакции. После пересоздания приложения только новые оплаты со свежим временем списания и доступным ClientID попадут в очередь. Остальные покупки передаёт браузер. После сетевого таймаута автоматического повтора нет, неопределённый результат требует сверки. Старая история не переотправляется.


### Проверка подключения Telegram

У приложения и двух ботов общий клиент. При заданном SOCKS резервный выход разрешается явно через `TELEGRAM_SOCKS_DIRECT_FALLBACK=1` в `.env`. В таком режиме таймаут подключения к прокси составляет три секунды. При отказе прокси клиент может установить прямое HTTPS-соединение только с api.telegram.org. Отправленный запрос повторно не отправляется. Ошибки проверки сертификата и авторизации прокси не переключают маршрут.

После обновления приложения и обоих Telegram-ботов проверьте журнал каждого бота на `[bot] getUpdates connected`. Эта запись появляется после получения корректного ответа при запуске и восстановлении. HTTP 401 или 409 означает сбой, даже если контейнер продолжает работать. Для последовательных запросов `getUpdates` клиент держит отдельное соединение, поэтому отправка сообщений может идти параллельно. Внутренние запросы к приложению не проходят через прокси.

Маршрут каждого бота виден по записи `polling TLS via SOCKS` или `polling TLS via direct fallback`. Пока работает прямой резерв, каждые две минуты бот проверяет TLS до Telegram через SOCKS без токена и HTTP-запроса. В журнал попадает только первый неудачный результат для текущего соединения. После `SOCKS probe passed` бот завершает текущий запрос и заново выбирает маршрут для следующего. Фактический возврат подтверждает запись `polling TLS via SOCKS`. Если прямое соединение закрывается раньше, таймер отменяется и новое подключение сразу начинается с SOCKS.
