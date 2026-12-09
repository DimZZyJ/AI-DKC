#!/bin/sh
# Подготовка локальной модели реранкера для Text Embeddings Inference.
#
# Состав и контрольные суммы файлов берутся из HuggingFace (или зеркала), поэтому
# смена модели - это RERANKER_REPO в .env, без правки docker-compose.yml:
#   GET  <base>/api/models/<repo>/tree/main?recursive=true  -> path, size, lfs.oid
#   HEAD <base>/<repo>/resolve/main/<file>                  -> запасной вариант
# Скачка идёт в <файл>.part с возобновлением (-C -), готовый файл проверяется по
# размеру и, если известна контрольная сумма, по sha256, и только затем
# переносится на место. Без сети сервис остаётся Up и повторяет попытку, чат в это
# время работает на порядке векторного поиска (у Rerank Chunks onError
# continueRegularOutput).
#
# Логирование. Каждая строка начинается с времени и "+N s" от старта контейнера, а
# весь путь к готовности разбит на фазы 1/3 (файлы модели) -> 2/3 (запуск TEI:
# загрузка весов и прогрев) -> 3/3 (Ready, /rerank отвечает). Во время докачки
# каждые RERANKER_PROGRESS_INTERVAL секунд печатается объём, процент, скорость и
# оценка остатка; во время запуска TEI - состояние порта 80. Именно эти строки
# показывают, сколько ещё ждать: контейнер в статусе Up сам по себе ничего не
# означает, пока не появилось "Ready:".
#
# Переменные окружения:
#   RERANKER_REPO       репозиторий модели (по умолчанию BAAI/bge-reranker-v2-m3)
#   RERANKER_BASE_URL   корень HF или зеркала (по умолчанию https://huggingface.co)
#   RERANKER_MODEL_DIR  каталог модели внутри контейнера
#                       (по умолчанию /data/models/<repo без слэшей>)
#   RERANKER_PREFER_ONNX=1 скачивать onnx/model.onnx вместо safetensors - TEI
#                       тогда использует ORT-бэкенд вместо candle (обычно быстрее)
#   RERANKER_MODEL_ID   аварийный режим: не путь, а ID репозитория - модель тянет
#                       сам TEI, и HF нужен при каждом старте
#   RERANKER_EXTRA_ARGS дополнительные аргументы text-embeddings-router
#                       (например --dtype bfloat16; в GPU-режиме TEI и так
#                       грузит float16)
#   RERANKER_PROGRESS_INTERVAL  период строк прогресса, с (по умолчанию 15)
#
# Режим GPU/CPU выбирается в docker-compose.yml переменными образа и runtime
# (по умолчанию CUDA-образ + nvidia runtime; на хост без NVIDIA -
# RERANKER_TEI_IMAGE=...:cpu-1.10 и RERANKER_RUNTIME=runc в .env). Скрипт
# подстраивается сам: в CUDA-образе виден nvidia-smi, поэтому он отключает
# ONNX-ветку и подбирает бинарник cuda-all образа по compute_cap.
#
# Аргументы командной строки (образа --json-output) здесь не используются.

boot=$(date +%s)
progress_interval=${RERANKER_PROGRESS_INTERVAL:-15}

# Строки с временем и секундами от старта: по ним видно, на какой фазе готовности
# сейчас контейнер и сколько фазы уже идут.
log() {
  printf '%s [+%ss] %s\n' "$(date '+%H:%M:%S')" "$(( $(date +%s) - boot ))" "$*"
}

phase() {
  log "=== $* ==="
}

# Байты в человекочитаемый вид (целые MiB/GiB - точности хватает для прогресса).
# Дроби GiB считаются через MiB, чтобы не переполнить 32-битную арифметику.
human() {
  bytes=${1:-0}
  case "$bytes" in ''|*[!0-9]*) bytes=0 ;; esac
  if [ "$bytes" -ge 1073741824 ]; then
    whole=$(( bytes / 1073741824 ))
    frac=$(( ((bytes % 1073741824) / 1048576 * 100 + 512) / 1024 ))
    if [ "$frac" -ge 100 ]; then
      whole=$(( whole + 1 ))
      frac=0
    fi
    printf '%s.%02d GiB' "$whole" "$frac"
  elif [ "$bytes" -ge 1048576 ]; then
    printf '%s MiB' "$(( bytes / 1048576 ))"
  elif [ "$bytes" -ge 1024 ]; then
    printf '%s KiB' "$(( bytes / 1024 ))"
  else
    printf '%s B' "$bytes"
  fi
}

log "reranker-entrypoint: старт, режим подготовки модели"
if command -v nvidia-smi >/dev/null 2>&1; then
  gpu_name=$(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -1)
  log "GPU: ${gpu_name:-известен (nvidia-smi доступен)}"
else
  log "GPU: nvidia-smi не виден - CPU-режим (или runtime без проброса карты)"
fi
if command -v nvidia-smi >/dev/null 2>&1; then
  free_kib=$(df -k /data 2>/dev/null | awk 'NR==2 { print $4 }')
  [ -n "$free_kib" ] && log "Диск /data: свободно $(human "$(( ${free_kib:-0} * 1024 ))")"
fi

repo=${RERANKER_REPO:-BAAI/bge-reranker-v2-m3}
base=${RERANKER_BASE_URL:-https://huggingface.co}
prefer_onnx=${RERANKER_PREFER_ONNX:-0}
override=${RERANKER_MODEL_ID:-}
# Должно быть не меньше RERANK_MAX_TEXTS в узле Collect Rerank Candidates, иначе /rerank отвечает 413.
tei_args="--max-batch-tokens 32768 --max-client-batch-size 32 ${RERANKER_EXTRA_ARGS:-}"
log "Модель: $repo, источник манифеста: $base"

# nvidia-smi есть только в CUDA-образе с подключенным GPU (или в cuda-all).
if command -v nvidia-smi >/dev/null 2>&1; then
  if [ "$prefer_onnx" = 1 ]; then
    log "WARN: GPU-образ TEI собран без ORT-бэкенда - RERANKER_PREFER_ONNX игнорируется"
  fi
  prefer_onnx=0
  log "Backend: CUDA (candle), USE_FLASH_ATTENTION=${USE_FLASH_ATTENTION:-1}"
fi

# В cuda-all образе бинарники называются text-embeddings-router-<cc>
# (75/80/90/100/120), выбор по compute_cap - как в штатном entrypoint образа.
router=$(command -v text-embeddings-router || true)
if [ -z "$router" ] && command -v nvidia-smi >/dev/null 2>&1; then
  cc=$(nvidia-smi --query-gpu=compute_cap --format=csv,noheader 2>/dev/null | head -1 | tr -d '., ')
  case "$cc" in
    75) suffix=75 ;;
    8[0-9]) suffix=80 ;;
    90) suffix=90 ;;
    100) suffix=100 ;;
    120) suffix=120 ;;
    *) suffix="" ;;
  esac
  [ -n "$suffix" ] && router=$(command -v "text-embeddings-router-$suffix" || true)
  if [ -n "$router" ]; then
    log "GPU: compute_cap $cc, выбран $(basename "$router")"
  else
    log "WARN: cuda-all образ не содержит бинарник для compute_cap $cc"
    log "WARN: задайте RERANKER_TEI_IMAGE под свою карту (turing-/86-/89-/hopper-/100-/120-)"
  fi
fi
router=${router:-/usr/local/bin/text-embeddings-router}

# Аварийный режим: не путь, а ID репозитория (или готовый путь) - докачка
# пропускается, TEI разбирается с моделью сам.
skip_fetch=0
case "$override" in
  "") : ;;
  /*)
    model=$override
    skip_fetch=1
    log "Модель задана путём: $model (докачка пропускается)"
    ;;
  *)
    model=$override
    skip_fetch=1
    log "RERANKER_MODEL_ID=$override - качает сам TEI, HuggingFace нужен при каждом старте"
    ;;
esac

if [ "$skip_fetch" -eq 0 ]; then
  if [ -z "${model:-}" ]; then
    slug=$(printf '%s' "$repo" | tr -c 'A-Za-z0-9._-' '_')
    model=${RERANKER_MODEL_DIR:-/data/models/$slug}
  fi
fi

log "Каталог модели: $model"

# ---------------------------------------------------------------------------
# Манифест: таблица "path<TAB>size<TAB>oid" в $manifest. oid = "-" если сумма
# неизвестна (обычные git-файлы HF отдают git-sha, а не sha256 содержимого).
# ---------------------------------------------------------------------------
manifest=$(mktemp) || manifest=/tmp/reranker-manifest.$$
files=$(mktemp) || files=/tmp/reranker-files.$$
log=$(mktemp) || log=/tmp/reranker-log.$$

field() {
  printf '%s' "$1" | sed -n "s/.*\"$2\":\"\([^\"]*\)\".*/\1/p" | head -1
}

numfield() {
  printf '%s' "$1" | sed -n "s/.*\"$2\":\([0-9][0-9]*\).*/\1/p" | head -1
}

manifest_from_api() {
  curl -fsSL --connect-timeout 10 --max-time 120 \
    "$base/api/models/$repo/tree/main?recursive=true" 2>/dev/null |
    sed 's/},{/}\
{/g' |
    grep '"type":"file"' |
    while IFS= read -r record; do
      path=$(field "$record" path)
      [ -n "$path" ] || continue
      size=$(numfield "$record" size)
      oid=$(printf '%s' "$record" | sed -n 's/.*"oid":"\([0-9a-f]\{64\}\)".*/\1/p' | head -1)
      printf '%s\t%s\t%s\n' "$path" "${size:-0}" "${oid:--}"
    done
}

manifest_from_head() {
  for name in config.json tokenizer.json tokenizer_config.json special_tokens_map.json \
              sentencepiece.bpe.model vocab.json merges.txt \
              model.safetensors model.safetensors.index.json pytorch_model.bin \
              onnx/model.onnx onnx/model.onnx_data; do
    # Без -f: curl печатает заголовки и ошибочного ответа тоже, поэтому статус
    # проверяем отдельно - у HuggingFace на отсутствующий файл это 404 с телом
    # "Entry not found" и content-length 15, что иначе выглядело бы как файл.
    headers=$(curl -sIL --connect-timeout 10 --max-time 60 \
                "$base/$repo/resolve/main/$name" 2>/dev/null | tr -d '\r')
    [ -n "$headers" ] || continue
    status=$(printf '%s\n' "$headers" | grep '^HTTP/' | tail -1 | cut -d' ' -f2)
    case "$status" in 200|206) : ;; *) continue ;; esac
    size=$(printf '%s\n' "$headers" | sed -n 's/^[Xx]-[Ll]inked-[Ss]ize: *\([0-9]*\).*/\1/p' | tail -1)
    [ -n "$size" ] || size=$(printf '%s\n' "$headers" | sed -n 's/^[Cc]ontent-[Ll]ength: *\([0-9]*\).*/\1/p' | tail -1)
    oid=$(printf '%s\n' "$headers" | sed -n 's/^[Xx]-[Ll]inked-[Ee][Tt]ag: *"\{0,1\}\([0-9a-f]\{64\}\).*/\1/p' | tail -1)
    printf '%s\t%s\t%s\n' "$name" "${size:-0}" "${oid:--}"
  done
}

have() {
  awk -F '\t' -v want="$1" '$1 == want { found = 1 } END { exit found ? 0 : 1 }' "$manifest"
}

entry_field() {
  awk -F '\t' -v want="$1" -v col="$2" '$1 == want { print $col; exit }' "$manifest"
}

# ---------------------------------------------------------------------------
# Отбор файлов: обязательная тройка config/tokenizer, веса (safetensors либо
# pytorch_model.bin, либо onnx по RERANKER_PREFER_ONNX) и мелкие дополнения,
# если они есть в репозитории.
# ---------------------------------------------------------------------------
build_file_list() {
  : > "$files"
  for required in config.json tokenizer.json tokenizer_config.json; do
    if ! have "$required"; then
      log "ERROR: $repo не содержит $required - TEI не сможет её загрузить"
      return 1
    fi
    printf '%s\n' "$required" >> "$files"
  done

  for extra in special_tokens_map.json sentencepiece.bpe.model vocab.json merges.txt; do
    have "$extra" && printf '%s\n' "$extra" >> "$files"
  done

  if [ "$prefer_onnx" = 1 ] && have onnx/model.onnx; then
    printf '%s\n' onnx/model.onnx >> "$files"
    have onnx/model.onnx_data && printf '%s\n' onnx/model.onnx_data >> "$files"
    log "Weights: ONNX (ORT backend), safetensors не скачиваются"
  elif have model.safetensors; then
    printf '%s\n' model.safetensors >> "$files"
    log "Weights: model.safetensors"
  elif have model.safetensors.index.json; then
    printf '%s\n' model.safetensors.index.json >> "$files"
    awk -F '\t' '$1 ~ /safetensors$/ { print $1 }' "$manifest" >> "$files"
    log "Weights: shards model-*.safetensors"
  elif have pytorch_model.bin; then
    printf '%s\n' pytorch_model.bin >> "$files"
    log "WARN: model.safetensors нет, берём pytorch_model.bin - TEI грузит его заметно медленнее"
  else
    log "ERROR: $repo не содержит ни safetensors, ни onnx, ни pytorch_model.bin"
    return 1
  fi
  return 0
}

# 0 = файл готов, 1 = нужна скачка/повтор, 2 = целостность не подтверждена.
verify_file() {
  path=$1
  size=$2
  oid=$3
  target="$model/$path"
  [ -s "$target" ] || return 1
  if [ "$size" != "0" ] && [ "$(stat -c%s "$target")" != "$size" ]; then
    log "INFO: $path лежит не полного размера ($(human "$(stat -c%s "$target")") из $(human "$size")) - требуется докачка"
    return 1
  fi
  if [ "$oid" != "-" ]; then
    # На весах в 2 ГиБ сумма читает весь файл - это отдельная заметная фаза,
    # без строки начала и конца выглядит как зависший контейнер.
    case "$size" in ''|*[!0-9]*) size=0 ;; esac
    if [ "$size" -ge 104857600 ]; then
      log "INFO: сверяю sha256 у $path ($(human "$size")) - диск читает файл целиком"
    fi
    sum_at=$(date +%s)
    actual=$(sha256sum "$target" | cut -d' ' -f1)
    if [ "$actual" != "$oid" ]; then
      log "WARN: $path не совпал по sha256 за $(( $(date +%s) - sum_at )) с"
      return 2
    fi
    if [ "$size" -ge 104857600 ]; then
      log "INFO: $path совпал по sha256 за $(( $(date +%s) - sum_at )) с"
    fi
  fi
  return 0
}

# 0 = готово, 1 = повторить раунд, 2 = манифест/файлы не сходятся (часовой backoff).
# Существующий файл никогда не удаляем: права на скачку имеем только над .part,
# иначе неверный манифест или кривое зеркало уничтожило бы уже лежащую модель.
fetch_file() {
  path=$1
  size=$2
  oid=$3
  target="$model/$path"
  if verify_file "$path" "$size" "$oid"; then
    log "OK: $path уже на месте и совпал с манифестом ($(human "$size"))"
    return 0
  fi
  if [ -s "$target" ]; then
    log "WARN: $path не совпал с манифестом (ожидается размер $size, sha256 $oid) - файл оставлен как есть"
    log "WARN: проверьте RERANKER_REPO/RERANKER_BASE_URL либо положите нужные файлы в $model"
    return 2
  fi
  mkdir -p "$(dirname "$target")"
  log "Downloading $path ($(human "$size")) into $target ..."
  resume_at=$(date +%s)
  resume_ofs=$(stat -c%s "$target.part" 2>/dev/null | tr -d ' ')
  [ -n "$resume_ofs" ] || resume_ofs=0
  [ "$resume_ofs" -gt 0 ] && log "INFO: продолжаю $path с $(human "$resume_ofs")"

  # Прогресс печатает этот скрипт, а не curl: -s подавляет собственную шкалу, а
  # строки раз в progress_interval секунд видно и в docker logs, и в compose ps.
  curl -fsSL --connect-timeout 10 --max-time 10800 --retry 5 --retry-delay 5 \
       -C - -o "$target.part" "$base/$repo/resolve/main/$path" </dev/null &
  transfer=$!
  prev=$resume_ofs
  prev_at=$resume_at
  while kill -0 "$transfer" 2>/dev/null; do
    sleep "$progress_interval"
    kill -0 "$transfer" 2>/dev/null || break
    have_bytes=$(stat -c%s "$target.part" 2>/dev/null | tr -d ' ')
    [ -n "$have_bytes" ] || have_bytes=0
    now_at=$(date +%s)
    dt=$(( now_at - prev_at )); [ "$dt" -gt 0 ] || dt=1
    step=$(( have_bytes - prev )); [ "$step" -gt 0 ] || step=0
    # Скорость в KiB/с: целые MiB на каналах 1-2 MiB/с выглядели бы как «1 MiB/с».
    rate_kib=$(( step / dt / 1024 ))
    case "$size" in ''|*[!0-9]*) size=0 ;; esac
    if [ "$size" -gt 0 ]; then
      pct=$(( have_bytes * 100 / size ))
      left=$(( size - have_bytes )); [ "$left" -gt 0 ] || left=0
      if [ "$step" -gt 0 ]; then eta="$(( left * dt / step )) с"; else eta="неизвестно"; fi
      log "PROGRESS: $path $(human "$have_bytes") из $(human "$size") (${pct}%), ${rate_kib} KiB/с, осталось ~${eta}"
    else
      log "PROGRESS: $path скачано $(human "$have_bytes"), ${rate_kib} KiB/с"
    fi
    prev=$have_bytes
    prev_at=$now_at
  done
  wait "$transfer"
  rc=$?
  if [ "$rc" -ne 0 ]; then
    log "WARN: $path transfer incomplete (curl exit $rc) после $(( $(date +%s) - resume_at )) с"
  else
    log "INFO: $path выгружен в .part за $(( $(date +%s) - resume_at )) с, сверяю"
  fi
  [ -s "$target.part" ] || return 1
  got=$(stat -c%s "$target.part")
  if [ "$size" != "0" ]; then
    if [ "$got" -gt "$size" ]; then
      log "WARN: $path.part больше ожидаемого ($got > $size), удаляем"
      rm -f "$target.part"
      return 2
    fi
    if [ "$got" != "$size" ]; then
      log "INFO: $path пока неполный ($(human "$got") из $(human "$size")), продолжим в следующем раунде"
      return 1
    fi
  fi
  mv -f "$target.part" "$target"
  verify_file "$path" "$size" "$oid"
  if [ $? -eq 2 ]; then
    log "WARN: скачанный $path не совпал по sha256, удаляем его"
    rm -f "$target"
    return 2
  fi
  log "OK: $path готов ($(human "$got"))"
  return 0
}

round() {
  : > "$log"
  at=$(date +%s)
  if ! manifest_from_api > "$manifest"; then
    : > "$manifest"
  fi
  if [ ! -s "$manifest" ]; then
    log "WARN: $base/api/models/$repo/tree не доступен за $(( $(date +%s) - at )) с, пробуем HEAD по известным файлам"
    manifest_from_head > "$manifest"
  fi
  if [ ! -s "$manifest" ]; then
    log "WARN: не удалось получить манифест $repo, повтор через 300 с"
    return 1
  fi
  log "INFO: манифест получен за $(( $(date +%s) - at )) с ($(wc -l < "$manifest" | tr -d ' ') файлов в репозитории)"

  if ! build_file_list; then
    cat "$manifest"
    return 2
  fi
  wanted=$(wc -l < "$files" | tr -d ' ')
  needed_bytes=0
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    sz=$(entry_field "$name" 2)
    case "$sz" in ''|*[!0-9]*) sz=0 ;; esac
    needed_bytes=$(( needed_bytes + sz ))
  done < "$files"
  log "INFO: к загрузке отобрано $wanted файлов, суммарно $(human "$needed_bytes")"

  status=0
  index=0
  while IFS= read -r path; do
    [ -n "$path" ] || continue
    index=$(( index + 1 ))
    log "INFO: файл $index/$wanted"
    fetch_file "$path" "$(entry_field "$path" 2)" "$(entry_field "$path" 3)"
    rc=$?
    if [ "$rc" -eq 2 ]; then
      status=2
    elif [ "$rc" -ne 0 ] && [ "$status" -eq 0 ]; then
      status=1
    fi
  done < "$files"
  return "$status"
}

# ---------------------------------------------------------------------------
# Запуск TEI. Роутер поднимает HTTP на :80 только после загрузки весов и прогрева,
# поэтому до строки "Ready:" узел Rerank Chunks получает connect ECONNREFUSED - это
# штатное состояние «ещё не готово», а не поломка стенда. TEI запускается фоном,
# чтобы этот скрипт успевал сообщать о переходах между фазами.
# ---------------------------------------------------------------------------
tei=
stop_tei() {
  if [ -n "$tei" ]; then
    log "Остановка по сигналу: завершаю TEI (pid $tei)"
    kill -TERM "$tei" 2>/dev/null
    sleep 2
  fi
  exit 143
}
trap stop_tei TERM INT

start_tei() {
  target=$1
  phase "2/3: запуск TEI (загрузка весов и прогрев модели)"
  log "INFO: команда: $router --model-id $target $tei_args"
  log "INFO: /rerank появится после надписи Ready в логах роутера - обычно 1-3 мин на GPU, до минуты на CPU"
  "$router" --model-id "$target" $tei_args &
  tei=$!
  log "INFO: pid TEI: $tei"

  state=
  beat=0
  while kill -0 "$tei" 2>/dev/null; do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 http://localhost/health 2>/dev/null || true)
    case "$code" in
      200|204) next=ready ;;
      ""|000)  next=closed ;;
      *)       next=loading ;;
    esac
    if [ "$next" != "$state" ]; then
      case "$next" in
        closed) log "WAIT: порт 80 ещё не слушается - TEI читает веса с диска (ECONNREFUSED из n8n в этот момент ожидаем)" ;;
        loading) log "WAIT: HTTP-сервер TEI поднялся, модель прогревается (HTTP $code)" ;;
        ready)
          log "Ready: /health отвечает, POST /rerank доступен (+$(( $(date +%s) - boot )) s от старта контейнера)"
          phase "3/3: реранкер готов, чат идёт с реранкингом топ-20 -> топ-6"
          ;;
      esac
      state=$next
      beat=0
    fi
    [ "$next" = ready ] && break
    sleep 5
    beat=$(( beat + 5 ))
    if [ "$beat" -ge $(( progress_interval * 2 )) ]; then
      log "WAIT: TEI ещё не готов, идёт $(( $(date +%s) - boot )) s (прогресс - в строках роутера выше)"
      beat=0
    fi
  done

  wait "$tei"
  rc=$?
  if [ "$state" != ready ]; then
    log "ERROR: TEI завершился (exit $rc) до готовности /rerank"
    log "ERROR: частые причины: CUDA_ERROR_UNSUPPORTED_PTX_VERSION (драйвер старее образа - RERANKER_TEI_IMAGE=cuda-1.8),"
    log "ERROR: не хватает VRAM/памяти, или в каталоге модели чужой tokenizer.json"
    return "$rc"
  fi
  log "TEI завершился (exit $rc)"
  return "$rc"
}

# ---------------------------------------------------------------------------
# Основной путь: файлы модели -> TEI.
# ---------------------------------------------------------------------------
if [ "$skip_fetch" -eq 1 ]; then
  phase "1/3: пропускается (модель задаёт TEI или готовый путь)"
  start_tei "$model"
  exit $?
fi

mkdir -p "$model"
phase "1/3: подготовка файлов модели ($model)"
existing=$(ls -1 "$model" 2>/dev/null | grep -cv '\.part$' || true)
existing=$(printf '%s' "$existing" | tr -d ' \n')
case "$existing" in ''|*[!0-9]*) existing=0 ;; esac
if [ "$existing" -gt 0 ]; then
  # Умножение считает shell, а не awk: mawk печатает большие числа как
  # "2.29326e+09", и такой размер не прошёл бы проверку ниже в human().
  du_kib=$(du -sk "$model" 2>/dev/null | cut -f1 | tr -d ' ')
  case "$du_kib" in ''|*[!0-9]*) du_kib=0 ;; esac
  log "INFO: в каталоге уже лежит $existing файлов на $(human "$(( du_kib * 1024 ))")"
else
  log "INFO: каталог пуст - первая докачка займёт от 20 до 40 минут на скорости 1-1,4 MiB/с"
fi

attempt=0
while :; do
  attempt=$(( attempt + 1 ))
  log "INFO: проход $attempt (прошло $(( $(date +%s) - boot )) с от старта)"
  round
  ready=$?
  [ "$ready" -eq 0 ] && break
  if [ "$ready" -eq 2 ]; then
    log "WARN: файлы модели не прошли проверку; проверьте RERANKER_REPO/RERANKER_BASE_URL"
    log "WARN: или положите модель в data/reranker/models вручную; повтор через 3600 с"
    log "WAIT: реранкер ещё не готов, чат работает на порядке векторного поиска"
    sleep 3600
  else
    log "WARN: reranker model is not ready, retrying in 300s; chat works with vector search order"
    log "WAIT: реранкер ещё не готов, чат работает на порядке векторного поиска"
    sleep 300
  fi
done

log "INFO: все файлы модели готовы за $(( $(date +%s) - boot )) с"
start_tei "$model"
exit $?
