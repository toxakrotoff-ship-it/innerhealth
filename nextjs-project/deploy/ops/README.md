## Ops scripts (VPS safety rails)

Эти скрипты живут на VPS и решают две задачи:

- защита от «убийства VPS» по диску/памяти + алерты в Telegram админам;
- фолбэк-синхронизация заказов ЮKassa, если webhook потерялся;
- пометка зависших checkout-сессий как ABANDONED (незавершённые оформления).

### Автоматический подъём из деплоя

`deploy/deploy.sh` и `deploy/deploy-quick.sh` сами поднимают всё что нужно:

1. вызывают `deploy/ops/setup-secrets.sh` — идемпотентно дописывают в `.env` отсутствующие
   секреты (`YOOKASSA_POLL_TOKEN`, `INFRA_ALERT_TOKEN`, `CHECKOUT_ABANDON_SCAN_TOKEN`),
   генерируя их через `openssl rand`;
2. после деплоя вызывают `deploy/ops/install-vps-safeguards.sh --non-interactive` —
   копирует ops-скрипты в `/opt/innerhealth/ops` и переустанавливает семь cron-заданий.

Условия для шага 2 (best-effort):

- доступен `crontab`;
- скрипт запущен как root, либо `sudo -n` уже разрешён (без пароля).

Если что-то из этого не выполнено, деплой пишет WARN и идёт дальше — статусы заказов
и без cron'а будут переключаться по webhook'у. Проставить cron вручную:

```bash
sudo -E ./deploy/ops/install-vps-safeguards.sh --non-interactive
```

Чтобы полностью пропустить шаг VPS-safeguards в деплое:

```bash
SKIP_VPS_SAFEGUARDS=1 ./deploy/deploy-quick.sh
```

### Что ставится в crontab

Строки помечаются маркером `# innerhealth-ops` и при повторных запусках
переустанавливаются (старые удаляются, не дублируются).

```cron
# Inner Health VPS safeguards (managed by install-vps-safeguards.sh) # innerhealth-ops
2,17,32,47 * * * * /opt/innerhealth/ops/prune-docker-build-cache.sh --if-needed # innerhealth-ops
30 3 * * * /opt/innerhealth/ops/docker-maintenance.sh --scheduled # innerhealth-ops
*/5 * * * * SITE_URL="…" INFRA_ALERT_TOKEN="…" /opt/innerhealth/ops/vps-monitor.sh # innerhealth-ops
* * * * * SITE_URL="…" YOOKASSA_POLL_TOKEN="…" /opt/innerhealth/ops/yookassa-poll.sh # innerhealth-ops
*/5 * * * * SITE_URL="…" CHECKOUT_ABANDON_SCAN_TOKEN="…" /opt/innerhealth/ops/checkout-abandon-scan.sh # innerhealth-ops
30 2 * * * SITE_URL="…" CDEK_CACHE_SYNC_TOKEN="…" /opt/innerhealth/ops/cdek-cache-sync.sh # innerhealth-ops
15 4 * * * PROJECT_DIR="/opt/innerhealth/nextjs-project" /opt/innerhealth/ops/ozon-points-sync.sh # innerhealth-ops
```

`checkout-abandon-scan.sh` помечает зависшие checkout-сессии (незавершённые оформления,
раздел админки «Незавершённые оформления») как `ABANDONED`, если активности не было
дольше таймаута (`CHECKOUT_ABANDON_TIMEOUT_MINUTES` в `.env` приложения, по умолчанию
60 минут). В отличие от поллера ЮKassa не критичен по задержке — достаточно раз в
5–10 минут.

`cdek-cache-sync.sh` раз в сутки ночью (02:30 по времени хоста) прогревает Postgres-кэш
СДЭК: полный список ПВЗ по всем регионам РФ + тарифы до популярных/реально используемых
городов назначения (история заказов + список крупных городов). Чекаут читает доставку
только из этого кэша (см. `src/app/api/cdek-widget/service/route.ts`), с фолбэком на
живой запрос к api.cdek.ru, если региона/города ещё нет в кэше — это убирает синхронную
зависимость виджета от ответа СДЭК, который иногда зависает на минуты. Долгий прогон —
`--max-time 1800` в самом скрипте.

Поллер ЮKassa дёргается каждую минуту, а throttle по возрасту заказа делается
в приложении (`src/lib/yookassa-sync-service.ts`):

| Возраст заказа | Минимальный интервал между опросами |
| -------------- | ----------------------------------- |
| 0 – 30 мин     | каждый прогон (≈ 1 мин)             |
| 30 мин – 6 ч   | 5 мин                               |
| 6 ч – 24 ч     | 15 мин                              |
| 24 ч – 7 дней  | 1 ч                                 |
| > 7 дней       | не опрашиваем                       |

### Откуда берутся параметры

`install-vps-safeguards.sh` ищет значения в таком порядке:

1. переменные окружения вызова (`SITE_URL`, `INFRA_ALERT_TOKEN`, `YOOKASSA_POLL_TOKEN`);
2. `<nextjs-project>/.env` (читается напрямую; `SITE_URL` подхватывается из `NEXTAUTH_URL`);
3. интерактивный `read` (только если есть TTY и нет `--non-interactive`).

`SKIP_VPS_SAFEGUARDS=1` в окружении деплоя полностью отключает шаг.

### Контроль кэша сборок

На 2-й, 17-й, 32-й и 47-й минуте каждого часа cron проверяет заполнение `/` по
`df -P`. При 78% и выше `prune-docker-build-cache.sh --if-needed` удаляет только
неиспользуемый кэш сборок командой `docker builder prune --all --force`.
Образы с тегами отката, контейнеры и тома сохраняются. Если кэш пуст, сборка
активна или общий файл блокировки занят, скрипт пропускает этот запуск.
Монитор предупреждает при заполнении от 80% или остатке менее 6 ГиБ.
При заполнении от 90% он отправляет одно критическое уведомление.

Проверка без удаления — `sudo /opt/innerhealth/ops/prune-docker-build-cache.sh --dry-run`.
Ручной запуск без аргументов игнорирует только порог заполнения. Логи доступны
через `journalctl -t innerhealth-ops -g 'build-cache:'`.

### Ежедневная очистка и две резервные копии

В 03:30 по времени сервера (`Europe/Moscow` на production)
`docker-maintenance.sh --scheduled` выполняет очистку и создаёт резервную копию БД.
Если идёт деплой, задача ждёт освобождения общей блокировки и запускается сразу после него.
Одновременно ждать или выполнять ночную задачу может только один процесс.
Ручной запуск при занятой блокировке по-прежнему завершается без очистки.

- Для `nextjs-project-app`, `nextjs-project-bot` и `nextjs-project-migrator` сохраняет текущие образы и два
  последних различных образа для отката каждого сервиса, упорядоченных по времени
  создания. `latest`, образы любых существующих контейнеров и чужие
  репозитории сохраняются. Для старых образов удаляются только конкретные теги,
  без `--force`. Если у мигратора отсутствует тег `latest`, его образы остаются на месте.
- Удаляет ненужные образы без тегов старше суток и весь неиспользуемый кеш сборки
  Docker. Первая сборка после ночной очистки будет дольше.
- Создаёт custom-format `pg_dump` из `nextjs-project-db-1`, проверяет оглавление
  и полное декодирование через `pg_restore`, затем атомарно публикует файл с
  правами `0600`. Из `/home/user1/innerhealth-backups` и `/opt/innerhealth/backups`
  оставляет суммарно две самые свежие копии по mtime. Обрабатываются только обычные
  файлы `innerhealth-*.dump` и `before-*.dump`; симлинки игнорируются.
  Обе сохраняемые копии проверяются до удаления старых. При ошибке создания или
  проверки старые копии не удаляются. Это проверка читаемости архива, а не пробное
  восстановление в отдельную БД.

`deploy.sh` и `deploy-quick.sh` перед сборкой сохраняют текущие образы приложения и
ботов под тегами `rollback-<image-id>`. Для одноразового мигратора тег отката
создаётся по ID `nextjs-project-migrator:latest` даже без контейнера. Деплой,
ночное обслуживание и очистка кэша используют общий `flock` на
`/opt/innerhealth/.docker-ops.lock`. Деплой при занятой блокировке просит повторить
запуск позже. Свободное место проверяется перед каждой сборкой и до запуска миграций.
Боты собираются через отдельную стадию `bot-builder` без сборки Next.js. В миграторе
Prisma CLI и движок миграций устанавливаются до копирования схемы и миграций.

После запуска сервисов оба сценария вызывают `finish_docker_deploy` под той же
блокировкой. Проверка ждёт семь работающих сервисов и ответ корзины из контейнера
nginx. Только после её успеха запускается `docker-retention.py images` по правилам
выше. Бэкапы, тома, кэш сборки и ПВЗ в этом шаге не затрагиваются. При точечной
выкладке подключите `deploy/ops/disk-guard.sh`, вызовите `acquire_docker_ops_lock`
и `save_docker_rollback_images` до первой сборки, затем `finish_docker_deploy`
в той же оболочке после успешной проверки релиза.

После резервного копирования `pvz-retention.py` проверяет публикации СДЭК и Ozon
обеих витрин. В `public/uploads` очистка затрагивает только файлы версий
`cdek-pvz/regions/<sha256>/<регион>.json` и
`ozon-pvz/{inner,sprint-power}/cities/<sha256>/<ключ города>.json`.
Сохраняются все файлы из текущих манифестов независимо от возраста и все
файлы за последние 30 дней по mtime. У остальных проверяется соответствие
содержимого хешу каталога. После удаления убирается только опустевший каталог версии.
При ошибке проверки любого манифеста, отсутствии действующего файла или публикации
старше 48 часов очистка не начинается. Перед удалением проверяются неизменность
манифеста и идентичность файла. Изменение останавливает дальнейшую очистку.

Синхронизации СДЭК и Ozon держат разделяемую блокировку
`/run/lock/innerhealth-pvz-publication.lock`. Ротация требует исключительную
блокировку и пропускает запуск при занятой блокировке. Она выполняется с низким
приоритетом от UID 1001 (пользователь приложения) через `setpriv`.
Ручной просмотр только ПВЗ без удаления доступен через
`python3 -IB /opt/innerhealth/ops/pvz-retention.py`. Для автоматического удаления
флаг `--apply` передаёт штатный скрипт обслуживания.

Ручная проверка без удаления и создания дампа:

```bash
sudo /opt/innerhealth/ops/docker-maintenance.sh --dry-run
```

Ручной запуск: `sudo /opt/innerhealth/ops/docker-maintenance.sh`.
Логи: `journalctl -t innerhealth-ops`.
Пути можно переопределить переменными `BACKUP_DIR`, `LEGACY_BACKUP_DIR`,
`DB_CONTAINER`, `DOCKER_OPS_LOCK_FILE` (последняя должна совпадать у деплоя и cron).
Установщик копирует `docker-retention.py` и `pvz-retention.py`. Нужны `python3`, `flock`, `ionice` и `setpriv`.
Проверки правил удаления: `python3 -B -m unittest discover -s deploy/ops -p 'test_*.py'`.

### Тонкая настройка

`vps-monitor.sh`:

- `DISK_WARN` (default 80) / `DISK_CRIT` (default 90)
- `DISK_FREE_WARN_MIB` (по умолчанию 6144 МиБ, предупреждение строго ниже этого значения)
- `MEM_WARN` (default 80) / `MEM_CRIT` (default 90)
- `DEDUPE_SECONDS` (default 1800 = 30 минут)

Проверка текущих порогов без отправки уведомлений и записи состояния доступна
через `/opt/innerhealth/ops/vps-monitor.sh --dry-run`.
Монитор сохраняет время успешной отправки в `/var/lib/innerhealth/infra-alerts.state`.
Cron запускает его от root; каталог и файл создаются до первой отправки.
Если состояние недоступно для записи, запуск завершается без отправки уведомлений.
Для ручного запуска от другого пользователя задайте `STATE_FILE` в доступном ему
каталоге. Старый файл `/var/tmp/innerhealth-infra-alerts.state` больше не используется:
в общем sticky-каталоге Linux может запрещать root дописывать файл другого владельца.

`yookassa-poll.sh`:

- `DAYS` (default 7) — глубина просмотра pending-заказов
- `TAKE` (default 100) — лимит на размер пачки за прогон

`checkout-abandon-scan.sh`:

- `MINUTES` (default — берётся `CHECKOUT_ABANDON_TIMEOUT_MINUTES` на стороне приложения, обычно 60)
- `TAKE` (default 500) — лимит на размер пачки за прогон

Опционально на стороне приложения:

- `YOOKASSA_IP_FILTER=off` — отключить IP-allowlist на webhook ЮKassa (по умолчанию включён,
  с актуальными CIDR-диапазонами включая IPv6 `2a02:5180::/32`). Полезно, если ЮKassa добавит
  новые IP, а нам нужно срочно принимать уведомления.

### Если запускаешь руками (без deploy.sh)

Для Ozon устанавливается ежедневная синхронизация ПВЗ в 04:15 по времени сервера (production — Europe/Moscow). `ozon-points-sync.sh` использует внутренний URL приложения и его `OZON_POINTS_SYNC_TOKEN`; секрет отсутствует в crontab. Обновляет обе витрины даже при выключенной доставке, блокирует повторный запуск через `flock`, возвращает ненулевой код при сбое. Логи: `journalctl -t innerhealth-ops`. Для ручной проверки: `sudo PROJECT_DIR=/opt/innerhealth/nextjs-project /opt/innerhealth/ops/ozon-points-sync.sh`.

```bash
# Один раз сгенерировать секреты в .env (если ещё нет):
./deploy/ops/setup-secrets.sh

# Поставить cron (sudo обязателен — пишет в /opt и crontab root'а):
sudo -E ./deploy/ops/install-vps-safeguards.sh --non-interactive
```

В интерактивном режиме (без `--non-interactive`) скрипт спросит недостающие значения
через `read`, что удобно при первой настройке.
