FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    UI_BIND=0.0.0.0 \
    UI_PORT=8081

WORKDIR /app

# Единственная сторонняя зависимость UI: разбор PDF при проверке договоров.
RUN pip install --no-cache-dir pypdf==5.1.0

COPY server.py contract_review.py ./
COPY web ./web

RUN useradd -m -u 1000 appuser && chown -R appuser:appuser /app
USER appuser

EXPOSE 8081

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD python -c "import urllib.request,sys; \
    sys.exit(0) if urllib.request.urlopen('http://127.0.0.1:8081/health').status==200 else sys.exit(1)"

CMD ["python", "server.py"]
