# ДКС ассистент — новый фронтенд (Vite + React + TypeScript)

Строится поверх того же протокола, что и прежний статический `web/` (его удаление — этап M5).

## Локальная разработка

1. Запустить прокси-сервер: `python server.py` из `AssistantWebUI/` (нужен `pypdf` в окружении;
   `CHAT_UPSTREAM` должен указывать на реальный webhook n8n или тестовый NDJSON-сервис).
2. Установить зависимости и запустить Vite:

```sh
cd ui
npm ci        # или npm install при первой установке
npm run dev   # http://127.0.0.1:5173, /api проксируется на http://127.0.0.1:8081
```

Адрес прокси меняется переменной `UI_SERVER` (например `UI_SERVER=http://127.0.0.1:8082 npm run dev`).

## Сборка и проверки

```sh
npm run build   # tsc --noEmit + vite build -> ui/dist (в git не попадает)
npm test        # vitest: NDJSON-парсер, нормализация источников, очистка ответа
```

## Конфигурация (единый источник лимитов)

Клиент не хранит лимиты и пункты меню в коде — всё приходит из `GET /api/config`.
Переменные окружения `server.py` (значения по умолчанию совпадают с прошлым поведением):

| Переменная | По умолчанию | Смысл |
| --- | --- | --- |
| `CHAT_SLOTS` | 12 | параллельные чат-запросы |
| `CONTRACT_SLOTS` | 1 | параллельные проверки договоров |
| `CHAT_MAX_CHARS` | 8000 | максимальная длина вопроса |
| `CHAT_MAX_BODY_BYTES` | 40000 | максимальное тело POST /api/chat |
| `CHAT_STREAM_TIMEOUT_MS` | 300000 | клиентский таймаут ответа |
| `CONTRACT_MAX_FILE_MB` | 5 | размер файла договора |
| `CONTRACT_MAX_TEXT_CHARS` | 12000 | символов текста на проверку |
| `CONTRACT_MAX_PAGES` | 30 | страниц PDF |
| `CONTRACT_EXTRACT_TIMEOUT_S` | 180 | время извлечения текста |
| `CONTRACT_OCR_PAGE_TIMEOUT_S` | 45 | OCR одной страницы |
| `CONTRACT_REVIEW_TIMEOUT_S` | 280 | запрос к review-webhook |
| `CONTRACT_EXTRACT_MAX_BODY_BYTES` | 7200000 | тело /api/contracts/extract |
| `CONTRACT_REVIEW_MAX_BODY_BYTES` | 140000 | тело /api/contracts/review |
| `UI_SAMPLE_QUESTIONS` | 3 типовых вопроса | примеры на стартовом экране, разделитель `\|` |
| `UI_PROJECTS_JSON` | 4 пункта меню | JSON-массив пунктов сайдбара |
| `UI_DIST` | `ui/dist` | каталог собранного SPA; если `index.html` там нет, сервер отдаёт старый whitelist из `web/` |

Лимиты пилота по-прежнему меняются синхронно с возможностями n8n workflow (см. AGENTS.md).

## Статус этапов

- M0–M4: каркас, `/api/config`, чат (стриминг NDJSON, источники, история в `sessionStorage`
  `dkc-assistant-live-v1`, совместимая со старым UI), перенос проверки договоров, раздача
  `ui/dist` из `server.py` (хэшированные ассеты с `immutable`, ETag/304), строгий CSP
  без `unsafe-inline` и multi-stage Dockerfile — реализованы.
- M5: удаление старого `web/`, тесты сервера, обновление AGENTS.md — в плане.

## Раздача статики (M4)

После `npm run build` сервер отдаёт `ui/dist`: `/` и нет-хэшированные файлы — `no-store`,
`/assets/*` — `public, max-age=31536000, immutable` с слабым ETag. Для старого `web/`
(пока он не удалён) сервер строит HTML-ответы с прежней CSP `unsafe-inline` — этот режим
включается автоматически, если `ui/dist/index.html` отсутствует (например, `UI_DIST=`несуществующий-путь`).
