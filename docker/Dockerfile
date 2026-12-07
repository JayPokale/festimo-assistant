# Stage 1: build the React UI (rag-chatbot frontend + Festimo backstage)
FROM node:22-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# Stage 2: the API (serves frontend/dist too)
FROM python:3.12-slim
ARG WITH_ML=0
WORKDIR /app
COPY requirements.txt requirements-ml.txt ./
RUN pip install --no-cache-dir -r requirements.txt \
 && if [ "$WITH_ML" = "1" ]; then pip install --no-cache-dir -r requirements-ml.txt; fi
COPY festimo ./festimo
COPY configs ./configs
COPY data/site ./data/site
COPY tests ./tests
COPY --from=web /web/dist ./frontend/dist
# Local fallbacks inside the container (used when the compose stores aren't set):
ENV DB_PATH=/tmp/festimo.db QDRANT_PATH=/tmp/qdrant_data PYTHONUNBUFFERED=1
EXPOSE 8000
# Secrets (LLM_API_KEY, APP_SECRET) come only from --env-file / compose env_file, never baked in.
CMD ["uvicorn", "festimo.api.main:app", "--host", "0.0.0.0", "--port", "8000", "--log-level", "warning"]
