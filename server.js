import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import { Readability } from "@mozilla/readability";
import { JSDOM } from "jsdom";
import Parser from "rss-parser";
import { translate as googleTranslate } from "@vitalets/google-translate-api";
import { GoogleDecoder } from "google-news-url-decoder";

dotenv.config();

const app = express();
const parser = new Parser();
const googleNewsDecoder = new GoogleDecoder();

const PORT = process.env.PORT || 3000;
const NEWS_QUERY = process.env.NEWS_QUERY || '"chronic myeloid leukemia" OR CML';
const NEWS_REGION = process.env.NEWS_REGION || "IN";
const NEWS_LANG = process.env.NEWS_LANG || "en";
const AUTO_CACHE_MS = Number(process.env.NEWS_CACHE_MS || 5 * 60 * 1000);
const LIBRETRANSLATE_URL =
  process.env.LIBRETRANSLATE_URL || "https://libretranslate.com/translate";
const LIBRETRANSLATE_API_KEY = process.env.LIBRETRANSLATE_API_KEY || "";
const TRANSLATION_PROVIDER = process.env.TRANSLATION_PROVIDER || "auto";
const ARTICLE_MAX_CHARS = Number(process.env.ARTICLE_MAX_CHARS || 12000);
const ARTICLE_TRANSLATE_CHUNK_CHARS = Number(
  process.env.ARTICLE_TRANSLATE_CHUNK_CHARS || 3500
);
const ARTICLE_READER_FALLBACK_URL =
  process.env.ARTICLE_READER_FALLBACK_URL || "https://r.jina.ai/";

const languageOptions = [
  { code: "en", name: "English" },
  { code: "ml", name: "Malayalam" },
  { code: "hi", name: "Hindi" },
  { code: "ta", name: "Tamil" },
  { code: "es", name: "Spanish" },
  { code: "fr", name: "French" },
];

let cachedNews = {
  fetchedAt: 0,
  items: [],
};

const articleTranslationCache = new Map();

app.use(cors());
app.use(express.json({ limit: "1mb" }));
app.use(express.static("public"));

app.get("/api/languages", (_req, res) => {
  res.json({
    sourceLanguage: "en",
    languages: languageOptions,
  });
});

app.get("/api/news", async (req, res) => {
  const refresh = req.query.refresh === "true";
  const now = Date.now();

  if (!refresh && now - cachedNews.fetchedAt < AUTO_CACHE_MS && cachedNews.items.length > 0) {
    return res.json({
      query: NEWS_QUERY,
      fetchedAt: cachedNews.fetchedAt,
      items: cachedNews.items,
      fromCache: true,
    });
  }

  try {
    const items = await fetchCmlNews();
    cachedNews = {
      fetchedAt: Date.now(),
      items,
    };

    res.json({
      query: NEWS_QUERY,
      fetchedAt: cachedNews.fetchedAt,
      items,
      fromCache: false,
    });
  } catch (error) {
    res.status(500).json({
      error: "Unable to fetch CML headlines right now.",
      details: error instanceof Error ? error.message : String(error),
    });
  }
});

app.post("/api/translate/batch", async (req, res) => {
  const { texts, target = "ml", source = "en" } = req.body ?? {};

  if (!Array.isArray(texts) || texts.length === 0) {
    return res.status(400).json({ error: "Provide a non-empty 'texts' array." });
  }

  if (texts.some((value) => typeof value !== "string")) {
    return res.status(400).json({ error: "All items in 'texts' must be strings." });
  }

  if (target === source) {
    return res.json({
      source,
      target,
      translations: texts,
      skipped: true,
    });
  }

  try {
    const translations = await Promise.all(
      texts.map((text) => translateText({ text, source, target }))
    );

    res.json({
      source,
      target,
      translations,
      skipped: false,
    });
  } catch (error) {
    res.status(502).json({
      error: "Translation service failed.",
      details: error instanceof Error ? error.message : String(error),
    });
  }
});

app.post("/api/article/translate", async (req, res) => {
  const { url, target = "ml", source = "en" } = req.body ?? {};

  if (typeof url !== "string" || !url.trim()) {
    return res.status(400).json({ error: "A valid 'url' is required." });
  }

  if (!isSafeHttpUrl(url)) {
    return res.status(400).json({ error: "Only http/https URLs are supported." });
  }

  const cacheKey = `${url}|${source}|${target}`;
  if (articleTranslationCache.has(cacheKey)) {
    return res.json({ ...articleTranslationCache.get(cacheKey), fromCache: true });
  }

  try {
    const resolvedUrl = await resolvePublisherUrl(url);
    const article = await fetchAndExtractArticle(resolvedUrl);

    if (!article.contentText) {
      return res.status(422).json({
        error: "Could not extract readable content from this article.",
      });
    }

    let translatedText = article.contentText;
    let translationSkipped = false;

    try {
      translatedText = await translateLongText({
        text: article.contentText,
        source,
        target,
        maxChunkChars: ARTICLE_TRANSLATE_CHUNK_CHARS,
      });
    } catch (translationError) {
      translationSkipped = true;
      translatedText = article.contentText;
      console.warn("Article translation skipped:", translationError);
    }

    const payload = {
      url: resolvedUrl,
      title: article.title,
      byline: article.byline,
      excerpt: article.excerpt,
      source,
      target,
      translatedText,
      charCount: article.contentText.length,
      translationSkipped,
    };

    articleTranslationCache.set(cacheKey, payload);
    res.json({ ...payload, fromCache: false });
  } catch (error) {
    res.status(502).json({
      error: "Unable to fetch or translate the full article.",
      details: error instanceof Error ? error.message : String(error),
    });
  }
});

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, at: new Date().toISOString() });
});

app.listen(PORT, () => {
  console.log(`CML news portal running on http://localhost:${PORT}`);
});

async function fetchCmlNews() {
  const query = encodeURIComponent(NEWS_QUERY);
  const feed = `https://news.google.com/rss/search?q=${query}&hl=${NEWS_LANG}-${NEWS_REGION}&gl=${NEWS_REGION}&ceid=${NEWS_REGION}:${NEWS_LANG}`;

  const parsed = await parser.parseURL(feed);
  const normalized = (parsed.items || []).map((item, index) => ({
    id: item.guid || item.link || `${Date.now()}-${index}`,
    title: sanitize(item.title),
    summary: sanitize(item.contentSnippet || item.content || "No summary available."),
    url: item.link || "#",
    source: item.creator || parsed.title || "Google News",
    publishedAt: item.isoDate || item.pubDate || new Date().toISOString(),
  }));

  const deduped = [];
  const seen = new Set();

  for (const entry of normalized) {
    if (!entry.url || seen.has(entry.url)) {
      continue;
    }

    seen.add(entry.url);
    deduped.push(entry);
  }

  return deduped.sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
}

async function translateText({ text, source, target }) {
  if (!text.trim()) {
    return text;
  }

  if (target === source) {
    return text;
  }

  if (TRANSLATION_PROVIDER === "google") {
    const result = await googleTranslate(text, { from: source, to: target });
    return result.text;
  }

  if (TRANSLATION_PROVIDER === "libre") {
    return translateWithLibre({ text, source, target });
  }

  try {
    return await translateWithLibre({ text, source, target });
  } catch (_error) {
    const result = await googleTranslate(text, { from: source, to: target });
    return result.text;
  }
}

async function translateWithLibre({ text, source, target }) {
  if (!text.trim()) {
    return text;
  }

  const body = {
    q: text,
    source,
    target,
    format: "text",
  };

  if (LIBRETRANSLATE_API_KEY) {
    body.api_key = LIBRETRANSLATE_API_KEY;
  }

  const response = await fetch(LIBRETRANSLATE_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Translator returned ${response.status}: ${errText}`);
  }

  const payload = await response.json();

  if (!payload.translatedText) {
    throw new Error("Translator payload missing translatedText.");
  }

  return payload.translatedText;
}

async function fetchAndExtractArticle(url) {
  const direct = await fetchArticleHtml(url);

  if (direct.ok) {
    const parsedDirect = parseReadableHtml(direct.html, url);
    if (parsedDirect.contentText) {
      return parsedDirect;
    }
  }

  const fallbackText = await fetchWithReaderFallback(url);
  if (fallbackText) {
    const cleanedFallback = cleanFallbackArticleText({
      text: fallbackText,
      title: direct.title,
    });
    const derivedTitle = cleanedFallback.split(/\n+/)[0]?.trim() || "";

    return {
      title: direct.title || derivedTitle,
      byline: "",
      excerpt: "",
      contentText: sanitize(cleanedFallback).slice(0, ARTICLE_MAX_CHARS),
    };
  }

  throw new Error(
    direct.errorMessage || "Could not extract readable article content from this source."
  );
}

async function fetchArticleHtml(url) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 12000);

  let response;
  try {
    response = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
      },
      redirect: "follow",
    });
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    return {
      ok: false,
      html: "",
      title: "",
      errorMessage: `Article fetch failed with status ${response.status}.`,
    };
  }

  const html = await response.text();
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);

  return {
    ok: true,
    html,
    title: sanitize(titleMatch?.[1] || ""),
    errorMessage: "",
  };
}

function parseReadableHtml(html, url) {
  const dom = new JSDOM(html, { url });
  const reader = new Readability(dom.window.document);
  const parsed = reader.parse();

  if (!parsed) {
    return {
      title: "",
      byline: "",
      excerpt: "",
      contentText: "",
    };
  }

  const contentText = sanitize(parsed.textContent).slice(0, ARTICLE_MAX_CHARS);

  return {
    title: sanitize(parsed.title),
    byline: sanitize(parsed.byline),
    excerpt: sanitize(parsed.excerpt),
    contentText,
  };
}

async function fetchWithReaderFallback(url) {
  try {
    const response = await fetch(`${ARTICLE_READER_FALLBACK_URL}${url}`, {
      headers: {
        Accept: "text/plain,text/markdown;q=0.9,*/*;q=0.1",
      },
    });

    if (!response.ok) {
      return "";
    }

    const text = await response.text();
    return text || "";
  } catch {
    return "";
  }
}

function cleanFallbackArticleText({ text, title }) {
  if (!text) {
    return "";
  }

  let cleaned = text.replace(/\r/g, "");

  const markdownMarker = cleaned.indexOf("Markdown Content:");
  if (markdownMarker !== -1) {
    cleaned = cleaned.slice(markdownMarker + "Markdown Content:".length);
  }

  if (title) {
    const escaped = escapeRegExp(title.trim());
    const titleHeading = new RegExp(`\\n#\\s+${escaped}\\s*`, "i");
    const match = cleaned.match(titleHeading);
    if (match?.index !== undefined) {
      cleaned = cleaned.slice(match.index + 1);
    }
  }

  if (cleaned.includes("\n# ")) {
    const firstHeading = cleaned.indexOf("\n# ");
    cleaned = cleaned.slice(firstHeading + 1);
  }

  cleaned = cleaned
    .replace(/!\[[^\]]*\]\([^\)]+\)/g, " ")
    .replace(/\[([^\]]+)\]\([^\)]+\)/g, "$1")
    .replace(/(^|\W)_([^_]+)_($|\W)/g, "$1$2$3")
    .replace(/^[ \t]*[*-][ \t]+/gm, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^Advertisement\s*$/gim, "")
    .replace(/^Listen\s*$/gim, "")
    .replace(/^0:00\s*\/.*$/gim, "")
    .replace(/^Interact with this article\s*$/gim, "")
    .replace(/^Ask Scout!?\s*$/gim, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const paragraphs = cleaned
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter((part) => isLikelyArticleParagraph(part));

  if (paragraphs.length === 0) {
    return cleaned;
  }

  return paragraphs.slice(0, 18).join("\n\n");
}

function isLikelyArticleParagraph(value) {
  if (!value || value.length < 60) {
    return false;
  }

  const lowered = value.toLowerCase();
  if (
    lowered.startsWith("news") ||
    lowered.startsWith("media") ||
    lowered.startsWith("conferences") ||
    lowered.startsWith("publications") ||
    lowered.startsWith("resources")
  ) {
    return false;
  }

  const urlCount = (value.match(/https?:\/\//g) || []).length;
  if (urlCount > 1) {
    return false;
  }

  const alphaCount = (value.match(/[a-z]/gi) || []).length;
  const symbolCount = (value.match(/[^a-z0-9\s.,;:'"!?()\-]/gi) || []).length;

  return alphaCount > 0 && symbolCount / alphaCount < 0.3;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function resolvePublisherUrl(url) {
  if (!isGoogleNewsUrl(url)) {
    return url;
  }

  try {
    const result = await googleNewsDecoder.decode(url);
    if (result?.status && isSafeHttpUrl(result.decoded_url)) {
      return result.decoded_url;
    }
  } catch (_error) {
    // Fall back to wrapper URL when decode fails.
  }

  return url;
}

async function translateLongText({ text, source, target, maxChunkChars }) {
  if (!text) {
    return "";
  }

  if (source === target) {
    return text;
  }

  const chunks = chunkTextBySentence(text, maxChunkChars);
  const translatedChunks = [];

  for (const chunk of chunks) {
    const translated = await translateText({ text: chunk, source, target });
    translatedChunks.push(translated);
  }

  return translatedChunks.join(" ");
}

function chunkTextBySentence(text, maxChunkChars) {
  const sentences = text.split(/(?<=[.!?])\s+/);
  const chunks = [];
  let current = "";

  for (const sentence of sentences) {
    if (!sentence.trim()) {
      continue;
    }

    if (current.length + sentence.length + 1 <= maxChunkChars) {
      current = current ? `${current} ${sentence}` : sentence;
      continue;
    }

    if (current) {
      chunks.push(current);
      current = "";
    }

    if (sentence.length <= maxChunkChars) {
      current = sentence;
      continue;
    }

    // Hard-split very long sentences so translators do not reject payload size.
    for (let i = 0; i < sentence.length; i += maxChunkChars) {
      chunks.push(sentence.slice(i, i + maxChunkChars));
    }
  }

  if (current) {
    chunks.push(current);
  }

  return chunks;
}

function isSafeHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function isGoogleNewsUrl(value) {
  try {
    const url = new URL(value);
    return url.hostname === "news.google.com";
  } catch {
    return false;
  }
}

function sanitize(value) {
  return String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
