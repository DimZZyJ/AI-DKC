# Ассистент по проектной документации — локальный стенд

RAG-ассистент: загрузка документов с OCR, чат по ним с векторным поиском (PGVector +
`bge-m3`) и локальным реранкером (TEI, по умолчанию на GPU), веб-интерфейс и пайплайн
проверки договоров. Всё поднимается одним `docker compose up -d`.

## Требования к хосту

- Docker с Compose v2 (Docker Desktop на Windows/macOS, Docker Engine на Linux).
- GPU NVIDIA — режим реранкера по умолчанию:
  - Windows: Docker Desktop на WSL2, обычный драйвер NVIDIA с поддержкой CUDA ≥ 12.2
    (примерно драйвер ≥ 535; проверено на RTX 4060 Laptop с драйвером 572.83);
  - Linux: драйвер NVIDIA + пакет `nvidia-container-toolkit`;
  - GPU от AMD/Intel или её отсутствие: стенд работает на CPU, две строки в `.env`
    (см. «Хост без NVIDIA» ниже).
- Доступ к HuggingFace при первом запуске: контейнер докачает модель реранкера
  (~2,1 ГиБ) в `data/reranker/`. Для зеркала — `RERANKER_BASE_URL` в `.env`.
  Модели Ollama (`bge-m3`, `qwen2.5:7b-instruct`) подтягиваются сами при старте
  контейнера `ollama`.
- Свободно ≥ 15 ГБ на диске `data/` (весовые модели, БД, файлы документов).

## Запуск

```sh
copy .env.example .env        # на Linux: cp .env.example .env
# в .env обязательно: N8N_RUNNERS_AUTH_TOKEN=<случайная строка>

docker compose config          # проверка конфигурации и переменных
docker compose up -d --build
docker compose logs -f reranker   # фазы 1/3 -> 2/3 -> "Ready:", первый запуск — ещё и докачка ~2,1 ГиБ
```

Дальше открыть `http://127.0.0.1:8082` (UI), `http://localhost:5678` (n8n, логин
`admin` / `yourpassword` — демо-значение, на рабочем сервере смените).

### Хост без NVIDIA

Две строки в `.env`, команды те же (каталог модели общий, перескачки нет):

```ini
RERANKER_TEI_IMAGE=ghcr.io/huggingface/text-embeddings-inference:cpu-1.10
RERANKER_RUNTIME=runc
```

После изменения пересоздать только реранкер: `docker compose up -d --force-recreate reranker`.

### GPU на другой карте

Ничего менять не нужно: универсальный образ `cuda-1.8` при старте определяет
compute capability и подбирает бинарник сам (в логах `reranker`:
`GPU: compute_cap 89, выбран text-embeddings-router-80`). Исключения — через
`RERANKER_TEI_IMAGE` в `.env`:

- GPU Blackwell (RTX 50xx, sm_100/120) или драйвер с CUDA ≥ 12.9 (≥ 575):
  `RERANKER_TEI_IMAGE=ghcr.io/huggingface/text-embeddings-inference:cuda-1.10`;
- ошибка `CUDA_ERROR_UNSUPPORTED_PTX_VERSION` — драйвер старее, чем требует образ
  (TEI 1.9+ собран на CUDA 12.9). Вернитесь на дефолтный `cuda-1.8` или обновите драйвер;
- ядро flash-attention падает на конкретном GPU/драйвере:
  `RERANKER_FLASH_ATTENTION=false`.

## Проверка после запуска

```sh
docker compose ps                          # все сервисы Up, reranker healthy
curl -s http://127.0.0.1:18082/health      # реранкер отвечает только после «Ready»
```

Реранк должен ставить релевантный текст выше (`score` больше у первой строки):

```sh
curl -s -X POST http://127.0.0.1:18082/rerank -H "Content-Type: application/json" -d "{\"query\":\"срок поставки\",\"texts\":[\"Поставка в течение 30 дней\",\"Оплата в течение 10 дней\"]}"
```

Чат: в UI задать вопрос по загруженному документу, уточняющий вопрос, открыть панель
источников. До `Ready` реранкера чат работает на порядке векторного поиска — это
штатное поведение, а не поломка.

### Как читать логи готовности реранкера

`docker compose logs -f reranker` — каждая строка с временем и `+N s` от старта
контейнера, путь разбит на три фазы (замер на GPU, модель уже скачана):

```text
15:32:25 [+0s]  === 1/3: подготовка файлов модели (/data/models/BAAI_bge-reranker-v2-m3) ===
15:32:26 [+1s]  INFO: к загрузке отобрано 6 файлов, суммарно 2.14 GiB
15:32:26 [+1s]  INFO: сверяю sha256 у model.safetensors (2.11 GiB) - диск читает файл целиком
15:32:40 [+15s] OK: model.safetensors уже на месте и совпал с манифестом (2.11 GiB)
15:32:40 [+15s] === 2/3: запуск TEI (загрузка весов и прогрев модели) ===
15:32:40 [+15s] WAIT: порт 80 ещё не слушается - TEI читает веса с диска (ECONNREFUSED из n8n в этот момент ожидаем)
15:33:00 [+35s] Ready: /health отвечает, POST /rerank доступен (+35 s от старта контейнера)
15:33:00 [+35s] === 3/3: реранкер готов, чат идёт с реранкингом топ-20 -> топ-6 ===
```

Пока нет строки `Ready:`, контейнер может быть в статусе `Up`, но `/rerank` не
отвечает — узел `Rerank Chunks` в этот момент и получает `connect ECONNREFUSED
<ip>:80`, после чего чат идёт на порядке векторного поиска. При первой докачке
между `1/3` и `2/3` появятся строки `PROGRESS: <файл> ... %, KiB/с, осталось ~N с`.
Чаще/реже их делает `RERANKER_PROGRESS_INTERVAL` в `.env` (по умолчанию 15 с).

## Порты на хосте

| Сервис | Порт |
|---|---|
| UI ассистента | 127.0.0.1:8082 |
| n8n | 5678 |
| Ollama | 11434 |
| Postgres (pgvector) | 5432 |
| Kafka (для хоста) | 29092 |
| Text Extractor API | 18000 |
| Реранкер (ручная проверка, loopback) | 127.0.0.1:18082 |
| Adminer / Kafka UI (профиль `monitoring`, не поднимается по умолчанию) | 32770 / 18081 |

## Эксплуатация

- **Workflow n8n**: корневые `*.json` импортируйте как новые workflow; для чата
  используется агент из `Build your first AI agent.json` (webhook-путь
  `dkc-assistant-chat`, `responseMode: responseNode`) — его production URL должен
  стоять в `CHAT_UPSTREAM`. Вебхук проверки договоров (`dkc-contract-review-v1`)
  в репозитории не поставляется — создаётся отдельно.
- **Уточняющие вопросы в чате**: перед поиском workflow переформулирует вопрос по истории
  диалога — узел `Resolve Search Query` ходит в Ollama (`http://ollama:11434/api/chat`,
  structured outputs). Если Ollama запускается не контейнером compose, адрес поправьте в этом
  узле; при недоступности или таймауте поиск идёт исходным вопросом, ответ не ломается.
- **OCR**: `curl -F "file=@document.pdf" http://localhost:18000/ingest`; воркеры —
  `docker compose up -d --scale text-extractor-worker=3`.
- **Смена модели реранкера**: `RERANKER_REPO` в `.env` +
  `docker compose up -d --force-recreate reranker` (подходят кросс-энкодеры TEI:
  `BAAI/bge-reranker-base`/`-large`, `Alibaba-NLP/gte-*-reranker-base`, финетюны;
  GGUF и LLM-rerankers — нет).
- **Лимиты пилота** (размер файла, длина вопроса, число параллельных проверок) —
  env-переменные `server.py`/`contract_review.py`, клиент получает их из
  `GET /api/config`; не задавайте их в коде UI.
- В `git` не попадают `data/`, `files/`, `.env` — не коммитьте runtime-данные и секреты.

Подробности архитектуры (потоки Kafka, узлы workflow, реранкинг в чате, режимы
реранкера, проверки кода перед push) — в `AGENTS.md`.
