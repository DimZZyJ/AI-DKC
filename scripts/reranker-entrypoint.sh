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
# Переменные окружения:
#   RERANKER_REPO       репозиторий модели (по умолчанию BAAI/bge-reranker-v2-m3)
#   RERANKER_BASE_URL   корень HF или зеркала (по умолчанию https://huggingface.co)
#   RERANKER_MODEL_DIR  каталог модели внутри контейнера
#                       (по умолчанию /data/models/<repo без слэшей>)
#   RERANKER_PREFER_ONNX=1 скачивать onnx/model.onnx вместо safetensors - TEI
#                       тогда использует ORT-бэкенд вместо candle (обычно быстрее)
#   RERANKER_MODEL_ID   аварийный режим: не путь, а ID репозитория - модель тянет
#                       сам TEI, и HF нужен при каждом старте
#
# Аргументы командной строки (образа --json-output) здесь не используются.

repo=${RERANKER_REPO:-BAAI/bge-reranker-v2-m3}
base=${RERANKER_BASE_URL:-https://huggingface.co}
prefer_onnx=${RERANKER_PREFER_ONNX:-0}
override=${RERANKER_MODEL_ID:-}
router=$(command -v text-embeddings-router || echo /usr/local/bin/text-embeddings-router)
tei_args="--max-batch-tokens 32768 --max-client-batch-size 32"

# Аварийный режим: пусть модель качает сам TEI (сеть нужна при каждом старте).
case "$override" in
  "") : ;;
  /*) model=$override ;;
  *)
    echo "Reranker model id: $override (download by TEI, HuggingFace needed at every start)"
    exec "$router" --model-id "$override" $tei_args
    ;;
esac

if [ -z "${model:-}" ]; then
  slug=$(printf '%s' "$repo" | tr -c 'A-Za-z0-9._-' '_')
  model=${RERANKER_MODEL_DIR:-/data/models/$slug}
fi

echo "Reranker repo: $repo"
echo "Reranker model dir: $model"
mkdir -p "$model"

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
      echo "ERROR: $repo не содержит $required - TEI не сможет её загрузить"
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
    echo "Weights: ONNX (ORT backend), safetensors не скачиваются"
  elif have model.safetensors; then
    printf '%s\n' model.safetensors >> "$files"
    echo "Weights: model.safetensors"
  elif have model.safetensors.index.json; then
    printf '%s\n' model.safetensors.index.json >> "$files"
    awk -F '\t' '$1 ~ /safetensors$/ { print $1 }' "$manifest" >> "$files"
    echo "Weights: shards model-*.safetensors"
  elif have pytorch_model.bin; then
    printf '%s\n' pytorch_model.bin >> "$files"
    echo "WARN: model.safetensors нет, берём pytorch_model.bin - TEI грузит его заметно медленнее"
  else
    echo "ERROR: $repo не содержит ни safetensors, ни onnx, ни pytorch_model.bin"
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
    return 1
  fi
  if [ "$oid" != "-" ]; then
    actual=$(sha256sum "$target" | cut -d' ' -f1)
    [ "$actual" = "$oid" ] || return 2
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
  verify_file "$path" "$size" "$oid" && return 0
  if [ -s "$target" ]; then
    echo "WARN: $path не совпал с манифестом (ожидается размер $size, sha256 $oid) - файл оставлен как есть"
    echo "WARN: проверьте RERANKER_REPO/RERANKER_BASE_URL либо положите нужные файлы в $model"
    return 2
  fi
  mkdir -p "$(dirname "$target")"
  echo "Downloading $path into $target ..."
  curl -fsSL --connect-timeout 10 --max-time 10800 --retry 5 --retry-delay 5 \
       -C - -o "$target.part" "$base/$repo/resolve/main/$path" ||
    echo "WARN: $path transfer incomplete"
  [ -s "$target.part" ] || return 1
  got=$(stat -c%s "$target.part")
  if [ "$size" != "0" ]; then
    if [ "$got" -gt "$size" ]; then
      echo "WARN: $path.part больше ожидаемого ($got > $size), удаляем"
      rm -f "$target.part"
      return 2
    fi
    if [ "$got" != "$size" ]; then
      echo "INFO: $path пока неполный ($got из $size байт), продолжим в следующем раунде"
      return 1
    fi
  fi
  mv -f "$target.part" "$target"
  verify_file "$path" "$size" "$oid"
  if [ $? -eq 2 ]; then
    echo "WARN: скачанный $path не совпал по sha256, удаляем его"
    rm -f "$target"
    return 2
  fi
  return 0
}

round() {
  : > "$log"
  if ! manifest_from_api > "$manifest"; then
    : > "$manifest"
  fi
  if [ ! -s "$manifest" ]; then
    echo "WARN: $base/api/models/$repo/tree не доступен, пробуем HEAD по известным файлам"
    manifest_from_head > "$manifest"
  fi
  if [ ! -s "$manifest" ]; then
    echo "WARN: не удалось получить манифест $repo, повтор через 300 с"
    return 1
  fi

  if ! build_file_list; then
    cat "$manifest"
    return 2
  fi

  status=0
  while IFS= read -r path; do
    [ -n "$path" ] || continue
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

while :; do
  round
  ready=$?
  [ "$ready" -eq 0 ] && break
  if [ "$ready" -eq 2 ]; then
    echo "WARN: файлы модели не прошли проверку; проверьте RERANKER_REPO/RERANKER_BASE_URL"
    echo "WARN: или положите модель в data/reranker/models вручную; повтор через 3600 с"
    sleep 3600
  else
    echo "WARN: reranker model is not ready, retrying in 300s; chat works with vector search order"
    sleep 300
  fi
done

exec "$router" --model-id "$model" $tei_args
