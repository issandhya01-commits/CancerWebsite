const state = {
  sourceLanguage: "en",
  targetLanguage: "en",
  languages: [],
  articles: [],
  translatedArticlesByLang: new Map(),
  translatedUIByLang: new Map(),
  articleModalCache: new Map(),
};

const uiLabels = {
  eyebrow: "Blood Cancer Focus",
  title: "CML Pulse",
  subtitle: "A continuously updated feed of headlines about Chronic Myeloid Leukemia.",
  languageLabel: "Read in",
  refreshButton: "Refresh Headlines",
  feedTitle: "Latest CML Headlines",
  readMore: "Read full article",
  loadingNews: "Loading latest CML headlines...",
  noNews: "No headlines found right now. Try refreshing.",
  translatedTo: "Translated to",
  showingEnglish: "Showing original English headlines.",
  refreshDone: "Headlines refreshed.",
  translateArticle: "Translate Article",
  articleModalLoading: "Fetching and translating full article...",
  articleModalError: "Could not fetch or translate this article.",
  articleModalByline: "By",
  articleModalClose: "Close",
  articleModalFallback: "Showing original English text due translator limits.",
};

const els = {
  languageSelect: document.querySelector("#languageSelect"),
  refreshButton: document.querySelector("#refreshButton"),
  statusText: document.querySelector("#statusText"),
  updatedAt: document.querySelector("#updatedAt"),
  newsList: document.querySelector("#newsList"),
  cardTemplate: document.querySelector("#newsCardTemplate"),
  articleModal: document.querySelector("#articleModal"),
  articleModalTitle: document.querySelector("#articleModalTitle"),
  articleModalMeta: document.querySelector("#articleModalMeta"),
  articleModalStatus: document.querySelector("#articleModalStatus"),
  articleModalContent: document.querySelector("#articleModalContent"),
  closeArticleModal: document.querySelector("#closeArticleModal"),
};

init().catch((error) => {
  console.error(error);
  setStatus("App failed to initialize.", true);
});

async function init() {
  bindEvents();
  await loadLanguages();
  applyUILabels(uiLabels);
  await loadNews({ forceRefresh: true });
  setupAutoRefresh();
}

function bindEvents() {
  els.languageSelect.addEventListener("change", async (event) => {
    state.targetLanguage = event.target.value;

    if (state.targetLanguage === state.sourceLanguage) {
      applyUILabels(uiLabels);
      renderNews();
      setStatus(uiLabels.showingEnglish);
      return;
    }

    await translateEverythingIfNeeded();
    renderNews();
  });

  els.refreshButton.addEventListener("click", async () => {
    await loadNews({ forceRefresh: true });
    if (state.targetLanguage !== state.sourceLanguage) {
      await translateEverythingIfNeeded({ forceRetranslateArticles: true });
      renderNews();
    }
  });

  els.newsList.addEventListener("click", async (event) => {
    const trigger = event.target.closest(".translate-article-btn");
    if (!trigger) {
      return;
    }

    const articleId = trigger.dataset.articleId;
    const article = findArticleById(articleId);

    if (!article) {
      return;
    }

    await openArticleModal(article);
  });

  els.closeArticleModal.addEventListener("click", closeArticleModal);

  els.articleModal.addEventListener("click", (event) => {
    const shouldClose = event.target.getAttribute("data-close-modal") === "true";
    if (shouldClose) {
      closeArticleModal();
    }
  });
}

async function loadLanguages() {
  const response = await fetch("/api/languages");
  if (!response.ok) {
    throw new Error("Could not load language options.");
  }

  const payload = await response.json();
  state.sourceLanguage = payload.sourceLanguage;
  state.targetLanguage = payload.sourceLanguage;
  state.languages = payload.languages;

  els.languageSelect.innerHTML = "";
  for (const lang of state.languages) {
    const option = document.createElement("option");
    option.value = lang.code;
    option.textContent = `${lang.name} (${lang.code.toUpperCase()})`;
    if (lang.code === payload.sourceLanguage) {
      option.selected = true;
    }
    els.languageSelect.append(option);
  }
}

async function loadNews({ forceRefresh = false } = {}) {
  setStatus(uiLabels.loadingNews);

  const response = await fetch(`/api/news?refresh=${forceRefresh}`);
  const payload = await response.json();

  if (!response.ok) {
    throw new Error(payload.error || "Could not load headlines.");
  }

  state.articles = payload.items || [];
  state.translatedArticlesByLang.clear();

  if (state.articles.length === 0) {
    els.updatedAt.textContent = "";
    els.newsList.innerHTML = `<p>${uiLabels.noNews}</p>`;
    return;
  }

  const updated = new Date(payload.fetchedAt);
  els.updatedAt.textContent = `Updated: ${updated.toLocaleString()}`;

  renderNews();
  setStatus(uiLabels.refreshDone);
}

function renderNews() {
  els.newsList.innerHTML = "";

  const articlesToRender = getRenderableArticles();

  const labels =
    state.targetLanguage === state.sourceLanguage
      ? uiLabels
      : state.translatedUIByLang.get(state.targetLanguage) || uiLabels;

  for (const article of articlesToRender) {
    const fragment = els.cardTemplate.content.cloneNode(true);
    const title = fragment.querySelector(".headline");
    const summary = fragment.querySelector(".summary");
    const source = fragment.querySelector(".source");
    const time = fragment.querySelector(".time");
    const link = fragment.querySelector(".read-more");
    const translateBtn = fragment.querySelector(".translate-article-btn");

    title.textContent = article.title;
    summary.textContent = article.summary;
    source.textContent = article.source;
    time.textContent = new Date(article.publishedAt).toLocaleString();
    link.href = article.url;
    link.textContent = labels.readMore;
    translateBtn.textContent = labels.translateArticle;
    translateBtn.dataset.articleId = article.id;

    els.newsList.append(fragment);
  }
}

function getRenderableArticles() {
  return state.targetLanguage === state.sourceLanguage
    ? state.articles
    : state.translatedArticlesByLang.get(state.targetLanguage) || state.articles;
}

function findArticleById(articleId) {
  const allArticles = [
    ...state.articles,
    ...Array.from(state.translatedArticlesByLang.values()).flat(),
  ];

  return allArticles.find((article) => article.id === articleId);
}

async function openArticleModal(article) {
  const targetLanguage =
    state.targetLanguage === state.sourceLanguage ? "ml" : state.targetLanguage;
  const cacheKey = `${article.url}|${targetLanguage}`;

  els.articleModal.classList.add("open");
  els.articleModal.setAttribute("aria-hidden", "false");
  els.articleModalTitle.textContent = article.title;
  els.articleModalMeta.textContent = article.source;
  els.articleModalContent.textContent = "";
  els.articleModalStatus.textContent = uiLabels.articleModalLoading;

  if (state.articleModalCache.has(cacheKey)) {
    const cached = state.articleModalCache.get(cacheKey);
    els.articleModalTitle.textContent = cached.title || article.title;
    els.articleModalMeta.textContent = buildModalMeta(cached);
    els.articleModalContent.textContent = cached.translatedText;
    els.articleModalStatus.textContent = "";
    return;
  }

  try {
    const response = await fetch("/api/article/translate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        url: article.url,
        source: state.sourceLanguage,
        target: targetLanguage,
      }),
    });

    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || uiLabels.articleModalError);
    }

    state.articleModalCache.set(cacheKey, payload);
    els.articleModalTitle.textContent = payload.title || article.title;
    els.articleModalMeta.textContent = buildModalMeta(payload);
    els.articleModalContent.textContent = payload.translatedText;
    els.articleModalStatus.textContent = payload.translationSkipped
      ? uiLabels.articleModalFallback
      : "";
  } catch (error) {
    console.error(error);
    els.articleModalStatus.textContent = uiLabels.articleModalError;
    els.articleModalContent.textContent =
      error instanceof Error ? error.message : String(error);
  }
}

function buildModalMeta(payload) {
  const pieces = [];
  if (payload.byline) {
    pieces.push(`${uiLabels.articleModalByline}: ${payload.byline}`);
  }
  if (payload.charCount) {
    pieces.push(`${payload.charCount} chars translated`);
  }
  return pieces.join(" | ");
}

function closeArticleModal() {
  els.articleModal.classList.remove("open");
  els.articleModal.setAttribute("aria-hidden", "true");
}

async function translateEverythingIfNeeded({ forceRetranslateArticles = false } = {}) {
  const lang = state.targetLanguage;

  if (lang === state.sourceLanguage) {
    return;
  }

  setStatus(`Translating content to ${lang.toUpperCase()}...`);

  if (!state.translatedUIByLang.has(lang)) {
    const translatedUILabels = await translateLabels(lang);
    state.translatedUIByLang.set(lang, translatedUILabels);
    applyUILabels(translatedUILabels);
  } else {
    applyUILabels(state.translatedUIByLang.get(lang));
  }

  if (!state.translatedArticlesByLang.has(lang) || forceRetranslateArticles) {
    const translatedArticles = await translateArticles(state.articles, lang);
    state.translatedArticlesByLang.set(lang, translatedArticles);
  }

  const labels = state.translatedUIByLang.get(lang) || uiLabels;
  const langName = state.languages.find((item) => item.code === lang)?.name || lang;
  setStatus(`${labels.translatedTo}: ${langName}`);
}

async function translateLabels(target) {
  const labelEntries = Object.entries(uiLabels);
  const texts = labelEntries.map(([, value]) => value);
  const translated = await requestTranslations(texts, target);

  const mapped = {};
  labelEntries.forEach(([key], index) => {
    mapped[key] = translated[index] || uiLabels[key];
  });

  return mapped;
}

async function translateArticles(articles, target) {
  if (articles.length === 0) {
    return [];
  }

  const sourceTexts = [];
  for (const article of articles) {
    sourceTexts.push(article.title, article.summary);
  }

  const translated = await requestTranslations(sourceTexts, target);
  const translatedArticles = [];

  for (let i = 0; i < articles.length; i += 1) {
    translatedArticles.push({
      ...articles[i],
      title: translated[i * 2] || articles[i].title,
      summary: translated[i * 2 + 1] || articles[i].summary,
    });
  }

  return translatedArticles;
}

async function requestTranslations(texts, target) {
  const response = await fetch("/api/translate/batch", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      source: state.sourceLanguage,
      target,
      texts,
    }),
  });

  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error || "Translation request failed.");
  }

  return payload.translations || texts;
}

function applyUILabels(labels) {
  document.querySelectorAll("[data-i18n]").forEach((element) => {
    const key = element.getAttribute("data-i18n");
    if (labels[key]) {
      element.textContent = labels[key];
    }
  });

  if (els.closeArticleModal) {
    els.closeArticleModal.setAttribute("aria-label", labels.articleModalClose || uiLabels.articleModalClose);
  }
}

function setupAutoRefresh() {
  const refreshEveryMs = 5 * 60 * 1000;
  window.setInterval(async () => {
    try {
      await loadNews({ forceRefresh: true });
      if (state.targetLanguage !== state.sourceLanguage) {
        await translateEverythingIfNeeded({ forceRetranslateArticles: true });
        renderNews();
      }
    } catch (error) {
      console.error(error);
      setStatus("Auto-refresh failed. Try manual refresh.", true);
    }
  }, refreshEveryMs);
}

function setStatus(message, isError = false) {
  els.statusText.textContent = message;
  els.statusText.style.color = isError ? "#9f1f15" : "#2b7a59";
}
