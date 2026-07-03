# CML Pulse

A full-stack website that aggregates live headlines about Chronic Myeloid Leukemia (CML) and can translate the complete interface + article text from English to Malayalam (and other languages).

## Features

- Live CML news feed from Google News RSS search
- Automatic refresh every 5 minutes
- Manual refresh button
- Translation toggle from English to Malayalam
- Extensible multi-language support via a language dropdown
- On-demand article window that fetches and translates full article text only when clicked
- Backend abstraction for translation provider with fallback:
	- `auto`: tries LibreTranslate, falls back to Google translate library
	- `libre`: force LibreTranslate endpoint
	- `google`: force Google translate library

## Tech stack

- Node.js + Express backend
- Vanilla HTML/CSS/JS frontend
- `rss-parser` for RSS ingestion
- External translation API via `/api/translate/batch`

## Run locally

1. Install dependencies:

```bash
npm install
```

2. Copy environment file:

```bash
copy .env.example .env
```

3. Start app:

```bash
npm run dev
```

4. Open:

- http://localhost:3000

## API endpoints

- `GET /api/news`: Fetch latest CML headlines
- `GET /api/languages`: Supported translation languages
- `POST /api/translate/batch`: Batch translate text array
- `POST /api/article/translate`: Fetch + translate a specific article on demand
- `GET /api/health`: Health check

## Switching APIs later

- To use a different news source, update `fetchCmlNews()` in `server.js`.
- To use Google Cloud Translate, Azure Translator, or DeepL, replace `translateText()` in `server.js`.

## Environment

- `TRANSLATION_PROVIDER=auto|libre|google`
- `LIBRETRANSLATE_URL=<endpoint>/translate`
- `LIBRETRANSLATE_API_KEY=<optional>`
- `ARTICLE_MAX_CHARS=<max article text passed to translator>`
- `ARTICLE_TRANSLATE_CHUNK_CHARS=<per-request translation chunk size>`
- `ARTICLE_READER_FALLBACK_URL=https://r.jina.ai/`

## Cost and free usage

- The app logic is free/open-source.
- News RSS ingestion is free.
- Translation provider costs depend on provider limits:
	- Free providers can rate-limit or require API keys.
	- In `auto` mode, if translation is throttled, the article window falls back to original English content so the feature still works.

## Production notes

- For high traffic, add response caching and rate limiting.
- Use a paid translation endpoint for reliability.
- Add persistent storage (optional) if you want archived CML headlines.
