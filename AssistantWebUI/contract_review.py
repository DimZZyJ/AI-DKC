"""Contract text extraction and bounded calls to the separate n8n workflow."""
import base64
import binascii
import http.client
import io
import json
import os
import re
import subprocess
import sys
import time
import socket
import zipfile
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parent

def env_int(name, default):
    try:
        return int(os.environ.get(name, '') or default)
    except ValueError:
        return default


def grouped(n):
    return f'{n:,}'.replace(',', ' ')

# Pilot limits are env-driven and published to the client through GET /api/config in server.py.
MAX_FILE = env_int('CONTRACT_MAX_FILE_MB', 5) * 1024 * 1024
MAX_TEXT = env_int('CONTRACT_MAX_TEXT_CHARS', 12000)
MAX_PAGES = env_int('CONTRACT_MAX_PAGES', 30)
REVIEW_PATH = '/webhook/dkc-contract-review-v1'
OCR_URL = os.getenv('CONTRACT_OCR_URL', 'http://127.0.0.1:18000/extract')
REVIEW_URL = os.getenv('CONTRACT_REVIEW_URL', 'http://127.0.0.1:8080' + REVIEW_PATH)
EXTRACT_TIMEOUT = env_int('CONTRACT_EXTRACT_TIMEOUT_S', 180)
OCR_PAGE_TIMEOUT = env_int('CONTRACT_OCR_PAGE_TIMEOUT_S', 45)
REVIEW_TIMEOUT = env_int('CONTRACT_REVIEW_TIMEOUT_S', 280)

class ContractError(ValueError):
    pass


def _http_target(url, timeout):
    parsed = urlsplit(url)
    if parsed.scheme not in ('http', 'https') or not parsed.hostname:
        raise ContractError('Некорректный адрес сервиса проверки')
    cls = http.client.HTTPSConnection if parsed.scheme == 'https' else http.client.HTTPConnection
    conn = cls(parsed.hostname, parsed.port, timeout=timeout)
    path = parsed.path or '/'
    if parsed.query:
        path += '?' + parsed.query
    return conn, path

def validate_document(d):
    if not isinstance(d, dict) or not isinstance(d.get('name'), str) or not 0 < len(d['name']) <= 200:
        raise ContractError('Некорректное имя документа')
    blocks = d.get('blocks')
    if not isinstance(blocks, list) or not 0 < len(blocks) <= 250:
        raise ContractError('В документе должно быть от 1 до 250 текстовых фрагментов')
    total, ids = 0, set()
    for b in blocks:
        if not isinstance(b, dict) or not isinstance(b.get('id'), str) or not re.fullmatch(r'b[0-9]+', b['id']) or b['id'] in ids:
            raise ContractError('Некорректная привязка к тексту')
        if not isinstance(b.get('text'), str) or not b['text'].strip():
            raise ContractError('Пустой фрагмент текста')
        if not isinstance(b.get('location'), str) or len(b['location']) > 150:
            raise ContractError('Некорректное расположение фрагмента')
        total += len(b['text'])
        ids.add(b['id'])
    if total > MAX_TEXT:
        raise ContractError(f'В документе {grouped(total)} символов. Пилот проверяет до {grouped(MAX_TEXT)} за один запуск. Загрузите отдельный раздел, текст не был обрезан.')
    return {'name': d['name'], 'blocks': blocks}

def has_large_image(page):
    """Detect raster pages with only a short searchable heading, without decoding images."""
    try:
        def visit(resources, depth=0):
            if depth > 3:
                return False
            resources = resources.get_object()
            objects = resources.get('/XObject', {})
            objects = objects.get_object() if hasattr(objects, 'get_object') else objects
            for value in objects.values():
                obj = value.get_object()
                if obj.get('/Subtype') == '/Image' and int(obj.get('/Width', 0)) >= 600 and int(obj.get('/Height', 0)) >= 600:
                    return True
                if obj.get('/Subtype') == '/Form' and visit(obj.get('/Resources', {}), depth + 1):
                    return True
            return False
        return visit(page.get('/Resources', {}))
    except (AttributeError, TypeError, ValueError):
        return False


def ocr_page(page, number, timeout):
    # The existing synchronous /extract endpoint does not enqueue or index files.
    # Pass one isolated page so its OCR result keeps the original page number.
    from pypdf import PdfWriter
    width, height = float(page.mediabox.width), float(page.mediabox.height)
    if width <= 0 or height <= 0 or width * height * (300 / 72) ** 2 > 25000000:
        raise ContractError(f'Страница {number} слишком большая для распознавания. Сохраните её в формате A4 или A3')
    writer = PdfWriter(); writer.add_page(page)
    buffer = io.BytesIO(); writer.write(buffer)
    boundary = 'dkc-contract-page-boundary'
    body = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="page.pdf"\r\nContent-Type: application/pdf\r\n\r\n'.encode()
            + buffer.getvalue() + f'\r\n--{boundary}--\r\n'.encode())
    conn, path = _http_target(OCR_URL, timeout)
    try:
        conn.request('POST', path, body=body, headers={'Content-Type': 'multipart/form-data; boundary=' + boundary})
        response = conn.getresponse(); raw = response.read(256001)
        if response.status != 200 or len(raw) > 256000:
            raise ContractError(f'Не удалось распознать страницу {number}. Проверка договора не выполнена')
        result = json.loads(raw)
        text = result.get('text') if isinstance(result, dict) else None
        if not isinstance(text, str) or len(text.strip()) < 20:
            raise ContractError(f'На странице {number} не удалось распознать достаточно текста. Она может быть пустой или нечёткой. Проверка договора не выполнена')
        return text
    except ContractError:
        raise
    except (socket.timeout, TimeoutError):
        raise ContractError(f'Истекло время распознавания страницы {number}. Попробуйте более чёткий скан или меньший документ')
    except (OSError, http.client.HTTPException, ValueError):
        raise ContractError(f'Сервис распознавания недоступен для страницы {number}. Повторите позже')
    finally:
        conn.close()


def extract(payload):
    name = payload.get('name', '')
    if not isinstance(name, str) or not 0 < len(name) <= 200 or not name.lower().endswith(('.docx', '.pdf')):
        raise ContractError('Загрузите файл DOCX или PDF')
    try:
        data = base64.b64decode(payload.get('content', ''), validate=True)
    except (ValueError, TypeError, binascii.Error):
        raise ContractError('Не удалось прочитать файл')
    if not 0 < len(data) <= MAX_FILE:
        raise ContractError(f'Размер файла должен быть от 1 байта до {MAX_FILE // (1024 * 1024)} МБ')
    blocks, warnings = [], []
    deadline = time.monotonic() + EXTRACT_TIMEOUT - 10
    def add(text, location):
        text = text.strip()
        if text:
            blocks.append({'id': 'b' + str(len(blocks) + 1), 'text': text, 'location': location})
    if name.lower().endswith('.docx'):
        ns = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            if sum(i.file_size for i in z.infolist()) > 40 * 1024 * 1024:
                raise ContractError('Слишком большой распакованный документ')
            parts = ['word/document.xml'] + sorted(n for n in z.namelist() if re.fullmatch(r'word/(header[0-9]+|footer[0-9]+|footnotes|endnotes)\.xml', n))
            for part in parts:
                if z.getinfo(part).file_size > 20 * 1024 * 1024:
                    raise ContractError('Слишком большой XML документа')
                root = ET.fromstring(z.read(part))
                if root.find('.//' + ns + 'ins') is not None or root.find('.//' + ns + 'del') is not None:
                    warnings.append('В файле есть исправления. Показан текст без удалённых фрагментов, проверьте принятие правок в Word.')
                for i, p in enumerate(root.iter(ns + 'p'), 1):
                    chunks = []
                    for e in p.iter():
                        if e.tag == ns + 't': chunks.append(e.text or '')
                        elif e.tag == ns + 'tab': chunks.append('\t')
                        elif e.tag in (ns + 'br', ns + 'cr'): chunks.append('\n')
                    location = f'Абзац {i}' if part == 'word/document.xml' else f'{Path(part).stem}, абзац {i}'
                    add(''.join(chunks), location)
                if root.find('.//' + ns + 'drawing') is not None:
                    warnings.append('Встроенные изображения не распознавались. Проверьте, нет ли в них условий договора.')
        warnings.append('Показан извлечённый текст, оформление и автоматическая нумерация Word могут отличаться от оригинала.')
    else:
        if not data.startswith(b'%PDF-'):
            raise ContractError('Файл не является PDF')
        sys.path.insert(0, str(ROOT / 'lib'))
        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted:
            raise ContractError('PDF защищён паролем. Загрузите открытый документ')
        if len(reader.pages) > MAX_PAGES:
            raise ContractError(f'Пилот принимает PDF до {MAX_PAGES} страниц')
        ocr_pages = []
        for i, page in enumerate(reader.pages, 1):
            try:
                text = page.extract_text() or ''
            except Exception:
                text = ''
            if len(text.strip()) < 20 or (len(text.strip()) < 500 and has_large_image(page)):
                remaining = deadline - time.monotonic()
                if remaining < 5:
                    raise ContractError('Истекло общее время распознавания. Загрузите договор меньшими разделами, проверка не выполнена')
                text = ocr_page(page, i, min(OCR_PAGE_TIMEOUT, remaining))
                ocr_pages.append(i)
            for j, paragraph in enumerate(re.split(r'\n\s*\n', text), 1):
                add(paragraph, f'Страница {i}, фрагмент {j}')
            if sum(len(b['text']) for b in blocks) > MAX_TEXT:
                validate_document({'name': name, 'blocks': blocks})
        if ocr_pages:
            warnings.append('Распознаны сканированные страницы: ' + ', '.join(map(str, ocr_pages)) + '. OCR может ошибаться в цифрах, датах и реквизитах. Сверьте извлечённый текст с оригиналом.')
        warnings.append('Показан извлечённый текст PDF с номерами страниц. Таблицы, порядок чтения и графические элементы нужно сверить с оригиналом.')
    if not blocks:
        raise ContractError('В документе не найден текст')
    document = validate_document({'name': name, 'blocks': blocks})
    return {'document': document, 'warnings': list(dict.fromkeys(warnings))}

def bounded_extract(payload):
    try:
        # UTF-8 on both sides: Cyrillic text must survive even when the parent locale is cp1251 (Windows).
        p = subprocess.run([sys.executable, str(Path(__file__).resolve()), '--extract'], input=json.dumps(payload), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=EXTRACT_TIMEOUT, encoding='utf-8', env=dict(os.environ, PYTHONIOENCODING='utf-8'))
        result = json.loads(p.stdout)
    except subprocess.TimeoutExpired:
        raise ContractError('Извлечение текста заняло слишком много времени. Попробуйте меньший файл')
    except (ValueError, OSError):
        raise ContractError('Не удалось извлечь текст. Проверьте файл DOCX или PDF')
    if 'error' in result:
        raise ContractError(result['error'])
    return result

def review(payload):
    document = validate_document(payload.get('document'))
    conn, path = _http_target(REVIEW_URL, timeout=REVIEW_TIMEOUT)
    try:
        conn.request('POST', path, body=json.dumps({'document': document}).encode(), headers={'Content-Type': 'application/json'})
        response = conn.getresponse()
        raw = response.read(256001)
        if response.status != 200 or len(raw) > 256000:
            raise ContractError('Процесс проверки недоступен или завершился с ошибкой. Повторите позже')
        result = json.loads(raw)
        if isinstance(result, list) and len(result) == 1: result = result[0]
        if not isinstance(result, dict) or not isinstance(result.get('issues'), list) or not isinstance(result.get('summary'), str):
            raise ContractError('Процесс проверки вернул неполный результат')
        return result
    finally:
        conn.close()

if __name__ == '__main__':
    if sys.platform.startswith('linux'):
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (768 * 1024 * 1024,) * 2)
        resource.setrlimit(resource.RLIMIT_CPU, (30, 30))
    try:
        print(json.dumps(extract(json.loads(sys.stdin.buffer.read(8 * 1024 * 1024))), ensure_ascii=False))
    except ContractError as e:
        print(json.dumps({'error': str(e)}, ensure_ascii=False))
    except Exception:
        print(json.dumps({'error': 'Файл повреждён или имеет неподдерживаемую структуру'}, ensure_ascii=False))
