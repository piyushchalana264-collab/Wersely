# Wersely PDF — single-service image: built frontend + FastAPI backend.
# Includes LibreOffice (Office -> PDF) and Tesseract (OCR engine dependency).
FROM node:20-slim AS frontend
WORKDIR /build
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm install --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 STATIC_DIR=/app/static PORT=8000 WERSELY_DB_PATH=/app/data/wersely.db
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
      libreoffice-writer libreoffice-calc libreoffice-impress \
      tesseract-ocr fonts-dejavu-core curl \
    && rm -rf /var/lib/apt/lists/*
COPY backend/requirements.txt ./
# ocrmypdf enables the OCR tool; if its install fails the API returns a clear 503.
RUN pip install --no-cache-dir -r requirements.txt \
    && pip install --no-cache-dir ocrmypdf==16.10.0 || pip install --no-cache-dir -r requirements.txt
COPY backend/app ./app
COPY --from=frontend /build/dist ./static
RUN mkdir -p /app/data && useradd -m wersely && chown -R wersely /app
USER wersely
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s CMD curl -fs http://localhost:${PORT}/api/health || exit 1
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT}"]
