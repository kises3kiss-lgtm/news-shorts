(() => {
  "use strict";

  const APP_VERSION_NAME = "1.5.0";
  const APP_VERSION_CODE = 6;
  const INTERVAL_PRESETS = [5, 8, 12, 15, 20];
  const RING_CIRCUMFERENCE = 119.38;
  const LIVE_POLL_MS = 45_000;
  const BREAKING_TITLE_RE = /(\[속보\]|\[긴급\]|\[1보\]|\[2보\]|\bbreaking\b|\burgent\b)/i;
  const PLACEHOLDER_SUMMARY_RE = /(화제 글입니다|커뮤니티 이슈입니다|인기 게시판에서 주목받고)/;

  const NEWS_CATEGORIES = [
    { id: "all", label: "전체" },
    { id: "society", label: "사회" },
    { id: "politics", label: "정치" },
    { id: "economy", label: "경제" },
    { id: "tech", label: "테크" },
    { id: "science", label: "과학" },
    { id: "global", label: "국제" },
    { id: "culture", label: "문화·스포츠" },
  ];

  const COMMUNITY_CATEGORIES = [
    { id: "all", label: "전체" },
    { id: "arca", label: "아카라이브" },
    { id: "reddit", label: "레딧" },
    { id: "tech_comm", label: "해커뉴스·긱뉴스" },
    { id: "kr_comm", label: "개드립·클리앙" },
  ];

  const STORAGE_KEYS = {
    interval: "newsshorts_interval_sec",
    autoplay: "newsshorts_autoplay",
    dedup: "newsshorts_reduce_dup",
    incomingMode: "newsshorts_incoming_mode",
    maxAgeHours: "newsshorts_max_age_hours",
    unseenFirst: "newsshorts_unseen_first",
    seenMap: "newsshorts_seen_v1",
    bookmarks: "newsshorts_bookmarks_v1",
    preferences: "newsshorts_preferences_v1",
  };

  function emptyPreferences() {
    return {
      reactions: {},
      keywords: {},
      categories: {},
      sources: {},
      dislikedTopics: {},
      disabledSources: [],
      updatedAt: 0,
    };
  }

  function loadBool(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      if (v === null) return fallback;
      return v === "true";
    } catch {
      return fallback;
    }
  }

  function loadIncomingMode() {
    try {
      const v = localStorage.getItem(STORAGE_KEYS.incomingMode);
      if (v === "banner" || v === "append") return v;
    } catch {
      // ignore
    }
    return "append";
  }

  function loadMaxAgeHours() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.maxAgeHours);
      if (raw !== null) {
        const n = Number(raw);
        if ([0, 6, 24, 72].includes(n)) return n;
      }
    } catch {
      // ignore
    }
    return 24; // Default: within 24 hours
  }

  function loadInterval() {
    try {
      const n = Number(localStorage.getItem(STORAGE_KEYS.interval));
      if (INTERVAL_PRESETS.includes(n)) return n;
    } catch {
      // ignore
    }
    return 8;
  }

  function loadBookmarks() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.bookmarks);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function loadSeenMap() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.seenMap);
      const parsed = raw ? JSON.parse(raw) : {};
      if (!parsed || typeof parsed !== "object") return {};
      const cutoff = Math.floor(Date.now() / 1000) - 7 * 86400;
      const cleaned = {};
      for (const [k, ts] of Object.entries(parsed)) {
        if (Number(ts) >= cutoff) cleaned[k] = Number(ts);
      }
      return cleaned;
    } catch {
      return {};
    }
  }

  function loadLocalPreferences() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.preferences);
      if (!raw) return emptyPreferences();
      const parsed = JSON.parse(raw);
      const merged = { ...emptyPreferences(), ...(parsed && typeof parsed === "object" ? parsed : {}) };
      if (!Array.isArray(merged.disabledSources)) merged.disabledSources = [];
      return merged;
    } catch {
      return emptyPreferences();
    }
  }

  const state = {
    mode: "major",
    newsCategory: "all",
    commCategory: "all",
    reduceDuplicates: loadBool(STORAGE_KEYS.dedup, true),
    incomingMode: loadIncomingMode(),
    maxAgeHours: loadMaxAgeHours(),
    unseenFirst: loadBool(STORAGE_KEYS.unseenFirst, true),
    seenMap: loadSeenMap(),
    collapsedCount: 0,
    rawNews: [],
    rawCommunity: [],
    items: [],
    knownIds: new Set(),
    newlyAddedIds: new Set(),
    activeIndex: 0,
    updatedAt: 0,
    autoplay: loadBool(STORAGE_KEYS.autoplay, true),
    intervalSec: loadInterval(),
    ttsEnabled: false,
    ttsSpeakingId: null,
    holdPaused: false,
    openDrawer: null,
    tabHidden: false,
    elapsedMs: 0,
    lastFrameTime: 0,
    showOriginalIds: new Set(),
    expandedSummaryIds: new Set(),
    summaryCache: new Map(),
    summaryPending: new Set(),
    bookmarks: loadBookmarks(),
    preferences: loadLocalPreferences(),
    interestsDirty: false,
    lastDislikeUndo: null,
    availableUpdate: null,
    toastTimer: null,
    seenTimer: null,
    ttsNextTimer: null,
  };

  const dom = {
    ambientBg: document.getElementById("ambient-bg"),
    feed: document.getElementById("feed-container"),
    progressFill: document.getElementById("progress-fill"),
    tabMajor: document.getElementById("tab-major"),
    tabLive: document.getElementById("tab-live"),
    tabCommunity: document.getElementById("tab-community"),
    slideCounter: document.getElementById("slide-counter"),
    categoryStrip: document.getElementById("category-strip"),
    newBanner: document.getElementById("new-stories-banner"),
    updateBanner: document.getElementById("update-banner"),
    btnRefresh: document.getElementById("btn-refresh"),
    btnInterests: document.getElementById("btn-interests"),
    interestBadge: document.getElementById("interest-badge"),
    btnBookmarks: document.getElementById("btn-bookmarks"),
    bookmarkBadge: document.getElementById("bookmark-badge"),
    btnAutoplay: document.getElementById("btn-autoplay"),
    autoplayIcon: document.getElementById("autoplay-icon"),
    autoplayLabel: document.getElementById("autoplay-label"),
    ringProgress: document.getElementById("ring-progress"),
    btnInterval: document.getElementById("btn-interval"),
    intervalValue: document.getElementById("interval-value"),
    btnTts: document.getElementById("btn-tts"),
    ttsLabel: document.getElementById("tts-label"),
    btnLike: document.getElementById("btn-like"),
    likeLabel: document.getElementById("like-label"),
    btnDislike: document.getElementById("btn-dislike"),
    dislikeLabel: document.getElementById("dislike-label"),
    btnTranslate: document.getElementById("btn-translate"),
    translateCode: document.getElementById("translate-code"),
    translateLabel: document.getElementById("translate-label"),
    btnSave: document.getElementById("btn-save"),
    saveLabel: document.getElementById("save-label"),
    btnShare: document.getElementById("btn-share"),
    btnPrev: document.getElementById("btn-prev"),
    btnNext: document.getElementById("btn-next"),
    pauseIndicator: document.getElementById("pause-indicator"),
    toast: document.getElementById("toast"),
    bookmarksDrawer: document.getElementById("bookmarks-drawer"),
    bookmarksList: document.getElementById("bookmarks-list"),
    interestsDrawer: document.getElementById("interests-drawer"),
    interestStats: document.getElementById("interest-stats"),
    interestsBody: document.getElementById("interests-body"),
    btnResetInterests: document.getElementById("btn-reset-interests"),
    btnApplyInterests: document.getElementById("btn-apply-interests"),
    btnWebBatchUpdate: document.getElementById("btn-web-batch-update"),
    optIncomingAppend: document.getElementById("opt-incoming-append"),
    optIncomingBanner: document.getElementById("opt-incoming-banner"),
    seenStats: document.getElementById("seen-stats"),
    btnToggleUnseen: document.getElementById("btn-toggle-unseen"),
    btnClearSeen: document.getElementById("btn-clear-seen"),
    inputCustomKw: document.getElementById("input-custom-kw"),
    btnAddKwLike: document.getElementById("btn-add-kw-like"),
    btnAddKwDislike: document.getElementById("btn-add-kw-dislike"),
    sourcesToggleList: document.getElementById("sources-toggle-list"),
    updateStatusText: document.getElementById("update-status-text"),
    btnCheckUpdate: document.getElementById("btn-check-update"),
    btnInstallUpdate: document.getElementById("btn-install-update"),
    relatedDrawer: document.getElementById("related-drawer"),
    relatedList: document.getElementById("related-list"),
  };

  let slideObserver = null;
  let holdTimer = null;
  let pointerStart = null;
  let wheelLocked = false;

  function activeCategory() {
    return state.mode === "community" ? state.commCategory : state.newsCategory;
  }

  function setActiveCategory(cat) {
    if (state.mode === "community") state.commCategory = cat;
    else state.newsCategory = cat;
  }

  function persistBookmarks() {
    try {
      localStorage.setItem(STORAGE_KEYS.bookmarks, JSON.stringify(state.bookmarks));
    } catch {
      // ignore
    }
    updateBadges();
  }

  function persistPreferences() {
    try {
      localStorage.setItem(STORAGE_KEYS.preferences, JSON.stringify(state.preferences));
    } catch {
      // ignore
    }
    updateBadges();
  }

  function persistSeenMap() {
    try {
      const entries = Object.entries(state.seenMap);
      if (entries.length > 850) {
        entries.sort((a, b) => b[1] - a[1]);
        state.seenMap = Object.fromEntries(entries.slice(0, 750));
      }
      localStorage.setItem(STORAGE_KEYS.seenMap, JSON.stringify(state.seenMap));
    } catch {
      // ignore
    }
  }

  function markArticleSeen(articleId) {
    if (!articleId) return;
    if (!state.seenMap[articleId]) {
      state.seenMap[articleId] = Math.floor(Date.now() / 1000);
      persistSeenMap();
    }
  }

  function showToast(msg, actionLabel = "", onAction = null, durationMs = 2000) {
    clearTimeout(state.toastTimer);
    dom.toast.innerHTML = "";
    dom.toast.classList.remove("hidden", "has-action");

    if (actionLabel && typeof onAction === "function") {
      dom.toast.classList.add("has-action");
      const span = document.createElement("span");
      span.textContent = msg;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "toast-undo-btn";
      btn.textContent = actionLabel;
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        clearTimeout(state.toastTimer);
        dom.toast.classList.add("hidden");
        onAction();
      });
      dom.toast.appendChild(span);
      dom.toast.appendChild(btn);
      state.toastTimer = setTimeout(() => {
        dom.toast.classList.add("hidden");
      }, Math.max(durationMs, 4200));
    } else {
      dom.toast.textContent = msg;
      state.toastTimer = setTimeout(() => {
        dom.toast.classList.add("hidden");
      }, durationMs);
    }
  }

  function formatRelativeTime(epochSec) {
    if (!epochSec) return "방금 전";
    const diff = Math.max(0, Math.floor(Date.now() / 1000) - epochSec);
    if (diff < 60) return "방금 전";
    if (diff < 3600) return `${Math.floor(diff / 60)}분 전`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}시간 전`;
    return `${Math.floor(diff / 86400)}일 전`;
  }

  function isCurrentlyBreaking(item) {
    if (!item || item.itemType !== "news") return false;
    const nowSec = Math.floor(Date.now() / 1000);
    const ageSec = Math.max(0, nowSec - (item.publishedAt || 0));
    if (ageSec <= 1800) return true;
    if (ageSec <= 10800 && BREAKING_TITLE_RE.test(item.title || "")) return true;
    return false;
  }

  function passesAgeFilter(item) {
    if (!item) return false;
    if (!state.maxAgeHours || state.maxAgeHours <= 0) return true;
    if (!item.publishedAt) return true;
    const nowSec = Math.floor(Date.now() / 1000);
    const ageSec = Math.max(0, nowSec - item.publishedAt);
    return ageSec <= state.maxAgeHours * 3600;
  }

  function isSourceDisabled(source) {
    const ds = state.preferences.disabledSources || [];
    return Boolean(source && ds.includes(source));
  }

  function getMonogram(source) {
    const clean = (source || "NEWS").trim();
    if (clean.includes("연합뉴스")) return "YNA";
    if (clean.includes("SBS")) return "SBS";
    if (clean.includes("한겨레")) return "HANI";
    if (clean.includes("매일경제")) return "MK";
    if (clean.includes("전자신문")) return "ET";
    if (clean.includes("NYT")) return "NYT";
    if (clean.includes("BBC")) return "BBC";
    if (clean.includes("Guardian")) return "GDN";
    if (clean.includes("France 24")) return "F24";
    if (clean.includes("CNBC")) return "CNBC";
    if (clean.includes("Al Jazeera")) return "AJ";
    if (clean.includes("Verge")) return "VRG";
    if (clean.includes("Ars")) return "ARS";
    if (clean.includes("ScienceDaily")) return "SCI";
    if (clean.includes("아카라이브")) return "ARCA";
    if (clean.includes("개드립")) return "DOG";
    if (clean.includes("클리앙")) return "CLIEN";
    if (clean.includes("GeekNews")) return "GEEK";
    if (clean.includes("Hacker News")) return "HN";
    if (clean.includes("Reddit")) return "r/";
    if (/^[A-Za-z0-9\s]+$/.test(clean)) {
      const words = clean.split(/\s+/);
      return words.length >= 2
        ? `${words[0][0]}${words[1][0]}`.toUpperCase()
        : clean.slice(0, 4).toUpperCase();
    }
    return clean.slice(0, 2);
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function isEffectivelyRunning() {
    return (
      state.autoplay &&
      !state.holdPaused &&
      !state.openDrawer &&
      !state.tabHidden &&
      state.items.length > 1
    );
  }

  function updateBadges() {
    const bmCount = state.bookmarks.length;
    dom.bookmarkBadge.textContent = String(bmCount);
    dom.bookmarkBadge.classList.toggle("hidden", bmCount === 0);

    const reactCount =
      Object.keys(state.preferences.reactions || {}).length +
      Object.keys(state.preferences.keywords || {}).length;
    dom.interestBadge.textContent = String(Math.min(99, reactCount));
    dom.interestBadge.classList.toggle("hidden", reactCount === 0);
  }

  function renderCategoryStrip() {
    const cats = state.mode === "community" ? COMMUNITY_CATEGORIES : NEWS_CATEGORIES;
    const current = activeCategory();
    const dedupText = state.reduceDuplicates
      ? state.collapsedCount > 0
        ? `중복줄임 -${state.collapsedCount}`
        : "중복줄임 ON"
      : "중복줄임 OFF";

    dom.categoryStrip.innerHTML =
      cats
        .map(
          (c) =>
            `<button class="cat-chip ${c.id === current ? "active" : ""}" data-category="${c.id}" type="button">${escapeHtml(c.label)}</button>`
        )
        .join("") +
      `<button id="btn-dedup" class="cat-chip dedup-chip ${state.reduceDuplicates ? "is-on" : ""}" type="button" aria-pressed="${state.reduceDuplicates}">${escapeHtml(dedupText)}</button>`;

    dom.categoryStrip.querySelectorAll(".cat-chip[data-category]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const cat = chip.dataset.category;
        if (cat === activeCategory()) return;
        setActiveCategory(cat);
        renderCategoryStrip();
        computeViewFromRaw();
      });
    });

    const dedupBtn = document.getElementById("btn-dedup");
    if (dedupBtn) dedupBtn.addEventListener("click", toggleDedup);
  }

  function isArticleDisliked(item) {
    return Boolean(item && state.preferences.reactions?.[item.id] === "dislike");
  }

  function isTopicDemoted(item) {
    if (!item) return false;
    if (item.topicKey && state.preferences.dislikedTopics?.[item.topicKey]) return true;
    return (item.interestScore || 0) <= -2.0;
  }

  function scoreArticleLocal(item) {
    const prefs = state.preferences;
    let score = 0;
    const kws = new Set(item.keywords || []);
    // Also match custom keywords against title/summary substrings!
    const textHay = `${item.title || ""} ${item.summary || ""}`.toLowerCase();
    for (const [kw, w] of Object.entries(prefs.keywords || {})) {
      if (kws.has(kw) || (kw.length >= 2 && textHay.includes(kw.toLowerCase()))) {
        score += w;
      }
    }
    score += prefs.categories?.[item.category] || 0;
    score += prefs.sources?.[item.source] || 0;
    if (item.topicKey && prefs.dislikedTopics?.[item.topicKey]) score -= 6.0;
    if (prefs.reactions?.[item.id] === "dislike") score -= 10.0;
    return Math.round(score * 100) / 100;
  }

  function interleaveByLang(list, koPerEn = 1) {
    const kr = list.filter((x) => x.lang === "ko");
    const en = list.filter((x) => x.lang === "en");
    const mixed = [];
    let i = 0;
    let j = 0;
    while (i < kr.length || j < en.length) {
      for (let c = 0; c < koPerEn && i < kr.length; c++) mixed.push(kr[i++]);
      if (j < en.length) mixed.push(en[j++]);
    }
    return mixed;
  }

  function sortBucket(list, cat, isDemotedBucket = false) {
    if (!list.length) return [];
    const copy = [...list];
    if (state.mode === "live") {
      if (isDemotedBucket) {
        copy.sort((a, b) => (b.interestScore - a.interestScore) || ((b.publishedAt || 0) - (a.publishedAt || 0)));
      } else {
        copy.sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
      }
      return copy;
    }
    if (isDemotedBucket) {
      copy.sort((a, b) => (b.interestScore - a.interestScore) || (b.majorScore - a.majorScore));
    } else {
      copy.sort((a, b) => b.majorScore - a.majorScore);
    }
    if (cat === "all") {
      return interleaveByLang(copy, state.mode === "community" ? 2 : 1);
    }
    return copy;
  }

  function computeViewFromRaw() {
    const base = state.mode === "community" ? state.rawCommunity : state.rawNews;
    const cat = activeCategory();

    // Filter out explicitly disliked articles, disabled sources, and articles outside date filter
    const sourcePool = base
      .filter((x) => !isArticleDisliked(x) && !isSourceDisabled(x.source) && passesAgeFilter(x))
      .map((x) => ({ ...x }));

    let pool = cat === "all" ? sourcePool : sourcePool.filter((x) => x.category === cat);

    let collapsed = 0;
    if (state.reduceDuplicates) {
      pool.sort(
        (a, b) => (a.clusterRank || 0) - (b.clusterRank || 0) || (b.publishedAt || 0) - (a.publishedAt || 0)
      );
      const seen = new Set();
      const deduped = [];
      for (const item of pool) {
        const tk = item.topicKey || item.id;
        if (seen.has(tk)) {
          collapsed += 1;
          continue;
        }
        seen.add(tk);
        deduped.push(item);
      }
      pool = deduped;
    }

    const now = Date.now() / 1000;
    for (const item of pool) {
      const interestScore = scoreArticleLocal(item);
      item.interestScore = interestScore;
      item.reaction = state.preferences.reactions?.[item.id] || null;
      item.isBreaking = isCurrentlyBreaking(item);
      const ageHours = Math.max(0.05, (now - (item.publishedAt || now)) / 3600);
      const recencyDecay = 1 / (1 + Math.log1p(ageHours));
      item.majorScore =
        (item.clusterSources || 1) * 3.2 +
        (item.isBreaking ? 1.5 : 0) +
        (item.sourceWeight || 1.0) * 1.4 +
        (item.image ? 0.8 : 0) +
        recencyDecay * 4.5 +
        interestScore * 1.1;
    }

    const normal = pool.filter((x) => !isTopicDemoted(x));
    const demoted = pool.filter((x) => isTopicDemoted(x));

    let ordered;
    if (state.unseenFirst) {
      const unseenNormal = normal.filter((x) => !state.seenMap[x.id]);
      const seenNormal = normal.filter((x) => Boolean(state.seenMap[x.id]));
      ordered = [
        ...sortBucket(unseenNormal, cat, false),
        ...sortBucket(seenNormal, cat, false),
        ...sortBucket(demoted, cat, true),
      ];
    } else {
      ordered = [...sortBucket(normal, cat, false), ...sortBucket(demoted, cat, true)];
    }

    state.items = ordered;
    state.collapsedCount = collapsed;
    renderCategoryStrip();
    renderFeed(true);
  }

  function applyLocalDelta(keywords, category, source, topicKey, sign, wasDislike) {
    const kwStep = wasDislike ? 2.5 : 2.0;
    const catStep = wasDislike ? 0.7 : 0.8;
    const srcStep = wasDislike ? 0.6 : 0.5;
    const prefs = state.preferences;

    for (const kw of (keywords || []).slice(0, 6)) {
      if (!kw) continue;
      const val = Math.round(((prefs.keywords[kw] || 0) + sign * kwStep) * 100) / 100;
      if (Math.abs(val) < 0.05) delete prefs.keywords[kw];
      else prefs.keywords[kw] = Math.max(-15, Math.min(15, val));
    }
    if (category) {
      const val = Math.round(((prefs.categories[category] || 0) + sign * catStep) * 100) / 100;
      if (Math.abs(val) < 0.05) delete prefs.categories[category];
      else prefs.categories[category] = Math.max(-10, Math.min(10, val));
    }
    if (source) {
      const val = Math.round(((prefs.sources[source] || 0) + sign * srcStep) * 100) / 100;
      if (Math.abs(val) < 0.05) delete prefs.sources[source];
      else prefs.sources[source] = Math.max(-10, Math.min(10, val));
    }
    if (topicKey) {
      if (sign < 0 && wasDislike) prefs.dislikedTopics[topicKey] = Math.floor(Date.now() / 1000);
      else if (sign > 0 && wasDislike) delete prefs.dislikedTopics[topicKey];
    }
  }

  function renderDeepSummaryHtml(item) {
    const cached = state.summaryCache.get(item.id);
    if (!state.expandedSummaryIds.has(item.id)) return "";
    if (!cached) {
      return `
        <div class="deep-summary-box">
          <div class="deep-summary-title">핵심 3줄 요약 불러오는 중...</div>
        </div>
      `;
    }
    if (!cached.bullets || !cached.bullets.length) {
      return `
        <div class="deep-summary-box">
          <div class="deep-summary-title">핵심 요약</div>
          <div class="deep-summary-list">${escapeHtml(item.summary || "원문 기사에서 추가 본문을 가져오지 못했습니다.")}</div>
        </div>
      `;
    }
    return `
      <div class="deep-summary-box">
        <div class="deep-summary-title">핵심 3줄 요약${cached.translated ? " · 자동번역" : ""}</div>
        <ul class="deep-summary-list">
          ${cached.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("")}
        </ul>
      </div>
    `;
  }

  function renderSlideCard(item, index) {
    const slide = document.createElement("article");
    slide.className = "news-slide";
    slide.dataset.index = String(index);
    slide.dataset.id = item.id;
    slide.style.setProperty("--card-accent-soft", `${item.accent || "#e12d39"}33`);

    const media = document.createElement("div");
    media.className = "slide-media";

    const buildFallback = () => {
      media.innerHTML = `
        <div class="slide-fallback">
          <div class="fallback-monogram">${escapeHtml(getMonogram(item.source))}</div>
        </div>
      `;
    };

    if (item.image) {
      const img = document.createElement("img");
      img.className = "slide-img";
      img.src = item.image;
      img.alt = "";
      img.loading = index <= 2 ? "eager" : "lazy";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      img.onerror = buildFallback;
      media.appendChild(img);
    } else {
      buildFallback();
    }

    const scrim = document.createElement("div");
    scrim.className = "slide-scrim";

    const showOrig = state.showOriginalIds.has(item.id);
    const headlineText = showOrig ? item.originalTitle : item.title;
    const summaryText = showOrig ? item.originalSummary : item.summary;
    const isEnglishDisplayed = showOrig && item.lang === "en";
    const isFresh = state.newlyAddedIds.has(item.id);
    const isBreakingNow = isCurrentlyBreaking(item);
    const isSeen = Boolean(state.seenMap[item.id]);
    const isInterestMatch = (item.interestScore || 0) >= 2.0;
    const isCommunity = item.itemType === "community";
    const isSummaryOpen = state.expandedSummaryIds.has(item.id);
    const relatedCount = Array.isArray(item.relatedStories) ? item.relatedStories.length : 0;
    const keywords = Array.isArray(item.keywords) ? item.keywords.slice(0, 3) : [];

    const content = document.createElement("div");
    content.className = "slide-content";
    content.innerHTML = `
      <div class="meta-line">
        ${isFresh ? '<span class="new-live-tag">NEW</span>' : ""}
        ${isBreakingNow ? '<span class="breaking-tag">속보</span>' : ""}
        ${item.categoryLabel ? `<span class="category-tag">${escapeHtml(item.categoryLabel)}</span>` : ""}
        ${isInterestMatch ? '<span class="interest-match-tag">관심 주제</span>' : ""}
        ${isSeen ? '<span class="seen-tag">읽음</span>' : ""}
        <span class="source-name">${escapeHtml(item.source)}</span>
        <span class="meta-dot">·</span>
        <span class="time-ago">${escapeHtml(formatRelativeTime(item.publishedAt))}</span>
        ${item.communityMeta ? `<span class="community-meta-tag">${escapeHtml(item.communityMeta)}</span>` : ""}
        ${
          item.translated
            ? `<span class="translated-tag">${showOrig ? "영문 원문" : "자동번역"}</span>`
            : ""
        }
      </div>
      <h2 class="story-headline ${isEnglishDisplayed ? "is-english" : ""}">${escapeHtml(headlineText)}</h2>
      ${
        !isSummaryOpen && summaryText
          ? `<p class="story-summary ${isEnglishDisplayed ? "is-english" : ""}">${escapeHtml(summaryText)}</p>`
          : ""
      }
      ${renderDeepSummaryHtml(item)}
      ${
        keywords.length
          ? `<div class="keyword-row">${keywords
              .map((k) => `<span class="kw-pill">#${escapeHtml(k)}</span>`)
              .join("")}</div>`
          : ""
      }
      <div class="story-footer">
        <a class="read-link" href="${escapeHtml(item.link)}" target="_blank" rel="noopener noreferrer">
          <span>${isCommunity ? "원문 글 보기" : "원문 기사 보기"}</span>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="7" y1="17" x2="17" y2="7" />
            <polyline points="7 7 17 7 17 17" />
          </svg>
        </a>
        <button class="summary-btn ${isSummaryOpen ? "is-open" : ""}" type="button">
          ${isSummaryOpen ? "요약 접기" : "3줄 핵심요약"}
        </button>
        ${
          relatedCount > 0
            ? `<button class="cluster-btn" type="button" data-cluster-index="${index}">같은 주제 +${relatedCount}건</button>`
            : ""
        }
      </div>
    `;

    const linkEl = content.querySelector(".read-link");
    linkEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (state.autoplay) setAutoplay(false, true);
      stopTts();
      if (window.AndroidBridge && window.AndroidBridge.openExternalUrl) {
        ev.preventDefault();
        window.AndroidBridge.openExternalUrl(item.link);
      }
    });

    const summaryBtn = content.querySelector(".summary-btn");
    if (summaryBtn) {
      summaryBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        toggleDeepSummary(item);
      });
    }

    const clusterBtn = content.querySelector(".cluster-btn");
    if (clusterBtn) {
      clusterBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openRelatedDrawer(item);
      });
    }

    slide.appendChild(media);
    slide.appendChild(scrim);
    slide.appendChild(content);
    return slide;
  }

  function replaceSlideElementById(articleId) {
    const idx = state.items.findIndex((x) => x.id === articleId);
    if (idx < 0) return;
    const item = state.items[idx];
    const allSlides = Array.from(dom.feed.querySelectorAll(".news-slide"));
    const oldSlide = allSlides.find((el) => el.dataset.id === articleId);
    if (!oldSlide) return;

    const replacement = renderSlideCard(item, idx);
    if (idx === state.activeIndex) {
      replacement.classList.add("is-active");
      if (!isEffectivelyRunning()) replacement.classList.add("is-paused");
    }
    if (slideObserver) slideObserver.unobserve(oldSlide);
    oldSlide.replaceWith(replacement);
    if (slideObserver) slideObserver.observe(replacement);
  }

  async function fetchArticleSummary(item, silent = false) {
    if (!item || !item.link) return null;
    if (state.summaryCache.has(item.id)) return state.summaryCache.get(item.id);
    if (state.summaryPending.has(item.id)) return null;
    state.summaryPending.add(item.id);

    try {
      const qs = new URLSearchParams({
        url: item.link,
        title: item.originalTitle || item.title || "",
        lang: item.lang || "ko",
      });
      const res = await fetch(`/api/article-summary?${qs.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.summaryCache.set(item.id, data);
      if (data && data.ok && data.lead) {
        const isThin = !item.summary || item.summary.length < 35 || PLACEHOLDER_SUMMARY_RE.test(item.summary);
        if (isThin) {
          item.summary = data.bullets.slice(0, 2).join(" ");
        }
      }
      return data;
    } catch {
      if (!silent) {
        state.summaryCache.set(item.id, { ok: false, bullets: [], lead: "" });
      }
      return null;
    } finally {
      state.summaryPending.delete(item.id);
    }
  }

  async function toggleDeepSummary(item) {
    if (state.expandedSummaryIds.has(item.id)) {
      state.expandedSummaryIds.delete(item.id);
      replaceSlideElementById(item.id);
      return;
    }
    // Pause countdown while user reads deep 3-bullet summary
    state.elapsedMs = 0;
    state.expandedSummaryIds.add(item.id);
    replaceSlideElementById(item.id);

    if (!state.summaryCache.has(item.id)) {
      await fetchArticleSummary(item, false);
      if (state.expandedSummaryIds.has(item.id)) {
        replaceSlideElementById(item.id);
      }
    }
  }

  function maybeAutoEnhanceSummary(item) {
    if (!item || !item.link) return;
    const isThin = !item.summary || item.summary.length < 35 || PLACEHOLDER_SUMMARY_RE.test(item.summary);
    if (!isThin || state.summaryCache.has(item.id) || state.summaryPending.has(item.id)) return;
    fetchArticleSummary(item, true).then((data) => {
      if (data && data.ok && data.lead) {
        replaceSlideElementById(item.id);
      }
    });
  }

  let activeSlideEl = null;
  let lastAutoplayLabelText = "";

  function renderFeed(resetScroll = true) {
    if (slideObserver) slideObserver.disconnect();
    dom.feed.innerHTML = "";
    activeSlideEl = null;
    stopTts();

    if (!state.items.length) {
      let emptySub = "아래 버튼을 눌러 웹에서 최신 뉴스를 일괄 조회해 보세요.";
      if (state.mode === "community" && activeCategory() === "reddit") {
        emptySub = "현재 네트워크에서 레딧 응답이 제한되었거나 로딩 중입니다. 잠시 후 다시 조회해 주세요.";
      } else if (state.maxAgeHours > 0) {
        const totalInMode = state.mode === "community" ? state.rawCommunity.length : state.rawNews.length;
        emptySub = `수집된 ${totalInMode}건 중 최근 ${state.maxAgeHours}시간 조건에 맞는 항목이 없습니다. 웹 일괄 업데이트를 누르거나 기간 필터를 넓혀 보세요.`;
      }
      dom.feed.innerHTML = `
        <div class="loading-slide">
          <p class="loading-title">표시할 항목이 없습니다</p>
          <p class="loading-sub">${escapeHtml(emptySub)}</p>
          <button id="btn-empty-web-refresh" class="empty-refresh-btn" type="button">웹에서 최신 뉴스 일괄 업데이트</button>
        </div>
      `;
      const emptyBtn = document.getElementById("btn-empty-web-refresh");
      if (emptyBtn) emptyBtn.addEventListener("click", runFullWebBatchUpdate);
      dom.slideCounter.textContent = "0 / 0";
      syncRailForActiveSlide();
      return;
    }

    const frag = document.createDocumentFragment();
    state.items.forEach((item, idx) => {
      frag.appendChild(renderSlideCard(item, idx));
    });
    dom.feed.appendChild(frag);

    if (resetScroll) {
      state.activeIndex = 0;
      state.elapsedMs = 0;
      dom.feed.scrollTo({ top: 0, behavior: "instant" });
    }

    slideObserver = new IntersectionObserver(
      (entries) => {
        let best = null;
        for (const entry of entries) {
          if (entry.isIntersecting && (!best || entry.intersectionRatio > best.intersectionRatio)) {
            best = entry;
          }
        }
        if (best && best.intersectionRatio >= 0.6) {
          const idx = Number(best.target.dataset.index);
          if (!Number.isNaN(idx) && idx !== state.activeIndex) {
            onActiveIndexChanged(idx);
          }
        }
      },
      { root: dom.feed, threshold: [0.6, 0.85] }
    );

    dom.feed.querySelectorAll(".news-slide").forEach((el) => slideObserver.observe(el));
    onActiveIndexChanged(Math.min(state.activeIndex, state.items.length - 1));
  }

  function onActiveIndexChanged(index) {
    const prevItem = state.items[state.activeIndex];
    if (prevItem && index !== state.activeIndex) {
      markArticleSeen(prevItem.id);
    }

    state.activeIndex = index;
    state.elapsedMs = 0;
    clearTimeout(state.seenTimer);
    clearTimeout(state.ttsNextTimer);

    // O(1) class toggle — never iterate 175 DOM slides during touch scrolling
    const nextEl = dom.feed.children[index] || null;
    if (activeSlideEl && activeSlideEl !== nextEl) {
      activeSlideEl.classList.remove("is-active");
    }
    if (nextEl && nextEl.classList.contains("news-slide")) {
      nextEl.classList.add("is-active");
      nextEl.classList.toggle("is-paused", !isEffectivelyRunning());
      activeSlideEl = nextEl;
    }

    const item = state.items[index];
    // Skip ambient background blur updates on mobile (< 700px) where it is hidden behind fullscreen cards
    if (window.innerWidth >= 700) {
      if (item && item.image) {
        dom.ambientBg.style.backgroundImage = `url("${item.image.replace(/"/g, '\\"')}")`;
      } else {
        dom.ambientBg.style.backgroundImage = "none";
      }
    }

    if (item) {
      state.seenTimer = setTimeout(() => markArticleSeen(item.id), 1800);
      maybeAutoEnhanceSummary(item);
    }

    const total = state.items.length;
    dom.slideCounter.textContent = `${String(index + 1).padStart(2, "0")} / ${String(total).padStart(2, "0")}`;
    syncRailForActiveSlide();
    updateProgressVisuals();

    if (state.ttsEnabled && isEffectivelyRunning()) {
      speakActiveSlide();
    } else {
      stopTts();
    }
  }

  function syncRailForActiveSlide() {
    const item = state.items[state.activeIndex];
    dom.intervalValue.textContent = `${state.intervalSec}s`;

    if (dom.btnTts) {
      dom.btnTts.classList.toggle("is-tts-on", state.ttsEnabled);
      if (dom.ttsLabel) dom.ttsLabel.textContent = state.ttsEnabled ? "읽는중" : "듣기";
    }

    if (state.autoplay) {
      dom.autoplayIcon.innerHTML = `
        <svg viewBox="0 0 24 24" fill="currentColor">
          <rect x="6" y="5" width="4" height="14" rx="1" />
          <rect x="14" y="5" width="4" height="14" rx="1" />
        </svg>
      `;
    } else {
      dom.autoplayIcon.innerHTML = `
        <svg viewBox="0 0 24 24" fill="currentColor">
          <polygon points="7 5 19 12 7 19 7 5" />
        </svg>
      `;
    }

    if (!item) {
      dom.btnTranslate.classList.add("hidden");
      dom.btnSave.classList.remove("is-saved");
      dom.btnLike.classList.remove("is-liked");
      dom.btnDislike.classList.remove("is-disliked");
      return;
    }

    const reaction = state.preferences.reactions?.[item.id] || item.reaction || null;
    dom.btnLike.classList.toggle("is-liked", reaction === "like");
    dom.likeLabel.textContent = reaction === "like" ? "관심+" : "좋아요";

    dom.btnDislike.classList.toggle("is-disliked", reaction === "dislike");
    dom.dislikeLabel.textContent = reaction === "dislike" ? "덜봄" : "덜보기";

    if (item.translated) {
      dom.btnTranslate.classList.remove("hidden");
      const showOrig = state.showOriginalIds.has(item.id);
      dom.btnTranslate.classList.toggle("is-active", showOrig);
      dom.translateCode.textContent = showOrig ? "KR" : "EN";
      dom.translateLabel.textContent = showOrig ? "번역" : "원문";
    } else {
      dom.btnTranslate.classList.add("hidden");
    }

    const saved = state.bookmarks.some((b) => b.id === item.id);
    dom.btnSave.classList.toggle("is-saved", saved);
    dom.saveLabel.textContent = saved ? "저장됨" : "저장";
  }

  function updateProgressVisuals() {
    const totalMs = state.intervalSec * 1000;
    const ratio = state.autoplay && !state.ttsEnabled ? Math.min(1, state.elapsedMs / totalMs) : 0;
    // GPU-composited scaleX — zero layout reflow on 60/120fps frames
    dom.progressFill.style.transform = `scaleX(${ratio.toFixed(4)})`;

    const offset = RING_CIRCUMFERENCE * (1 - ratio);
    dom.ringProgress.style.strokeDashoffset = `${offset.toFixed(1)}`;

    let nextLabel;
    if (!state.autoplay) nextLabel = "정지";
    else if (state.holdPaused) nextLabel = "잠깐멈춤";
    else if (state.ttsEnabled) nextLabel = "음성";
    else nextLabel = `${Math.max(1, Math.ceil((totalMs - state.elapsedMs) / 1000))}초`;

    if (nextLabel !== lastAutoplayLabelText) {
      lastAutoplayLabelText = nextLabel;
      dom.autoplayLabel.textContent = nextLabel;
    }
  }

  function goToIndex(nextIdx) {
    if (!state.items.length) return;
    const wrapped = ((nextIdx % state.items.length) + state.items.length) % state.items.length;
    const targetSlide = dom.feed.querySelector(`.news-slide[data-index="${wrapped}"]`);
    if (targetSlide) targetSlide.scrollIntoView({ behavior: "smooth", block: "start" });
    onActiveIndexChanged(wrapped);
  }

  function setAutoplay(enabled, silent = false) {
    state.autoplay = enabled;
    try {
      localStorage.setItem(STORAGE_KEYS.autoplay, String(enabled));
    } catch {
      // ignore
    }
    if (!enabled) {
      state.elapsedMs = 0;
      stopTts();
    } else if (state.ttsEnabled && isEffectivelyRunning()) {
      speakActiveSlide();
    }
    const activeSlide = dom.feed.querySelector(".news-slide.is-active");
    if (activeSlide) activeSlide.classList.toggle("is-paused", !isEffectivelyRunning());
    syncRailForActiveSlide();
    updateProgressVisuals();
    if (!silent) {
      showToast(enabled ? `자동넘기기 켜짐 (${state.intervalSec}초)` : "자동넘기기 일시정지");
    }
  }

  function cycleInterval() {
    const currIdx = INTERVAL_PRESETS.indexOf(state.intervalSec);
    const nextSec = INTERVAL_PRESETS[(currIdx + 1) % INTERVAL_PRESETS.length];
    state.intervalSec = nextSec;
    state.elapsedMs = 0;
    try {
      localStorage.setItem(STORAGE_KEYS.interval, String(nextSec));
    } catch {
      // ignore
    }
    if (!state.autoplay) setAutoplay(true, true);
    syncRailForActiveSlide();
    updateProgressVisuals();
    showToast(`자동넘기기 간격: ${nextSec}초`);
  }

  // --- Hands-Free Free On-Device TTS ---
  function stopTts() {
    clearTimeout(state.ttsNextTimer);
    state.ttsSpeakingId = null;
    if (window.AndroidBridge && window.AndroidBridge.stopSpeaking) {
      try {
        window.AndroidBridge.stopSpeaking();
      } catch {
        // ignore
      }
    }
    if (typeof window.speechSynthesis !== "undefined") {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
  }

  function speakActiveSlide() {
    const item = state.items[state.activeIndex];
    if (!item || !state.ttsEnabled || !isEffectivelyRunning()) return;
    stopTts();

    const cached = state.summaryCache.get(item.id);
    const bodyText =
      cached && cached.bullets && cached.bullets.length
        ? cached.bullets.slice(0, 2).join(". ")
        : item.summary && !PLACEHOLDER_SUMMARY_RE.test(item.summary)
        ? item.summary
        : "";
    const speechText = `${item.source || "뉴스"}. ${item.title || ""}. ${bodyText}`.trim().slice(0, 420);
    state.ttsSpeakingId = item.id;

    if (window.AndroidBridge && window.AndroidBridge.speakText) {
      try {
        window.AndroidBridge.speakText(speechText, item.id);
        return;
      } catch {
        // fall through to Web Speech API
      }
    }

    if (typeof window.speechSynthesis !== "undefined") {
      try {
        const utt = new SpeechSynthesisUtterance(speechText);
        utt.lang = "ko-KR";
        utt.rate = 1.05;
        utt.onend = () => window.__onTtsDone(item.id);
        utt.onerror = () => window.__onTtsDone(item.id);
        window.speechSynthesis.speak(utt);
      } catch {
        // ignore
      }
    }
  }

  function toggleTts() {
    state.ttsEnabled = !state.ttsEnabled;
    if (state.ttsEnabled) {
      if (!state.autoplay) setAutoplay(true, true);
      syncRailForActiveSlide();
      updateProgressVisuals();
      showToast("음성 읽어주기 ON · 다 읽으면 다음 뉴스로 이동");
      speakActiveSlide();
    } else {
      stopTts();
      syncRailForActiveSlide();
      updateProgressVisuals();
      showToast("음성 읽어주기 OFF");
    }
  }

  window.__onTtsDone = function (articleId) {
    if (!state.ttsEnabled || state.ttsSpeakingId !== articleId) return;
    state.ttsSpeakingId = null;
    if (!isEffectivelyRunning()) return;
    clearTimeout(state.ttsNextTimer);
    state.ttsNextTimer = setTimeout(() => {
      if (state.ttsEnabled && isEffectivelyRunning()) {
        goToIndex(state.activeIndex + 1);
      }
    }, 650);
  };

  // --- Dislike Instant Remove + Undo ---
  function removeSlideById(articleId) {
    const idx = state.items.findIndex((x) => x.id === articleId);
    if (idx < 0) return;

    state.items.splice(idx, 1);
    const allSlides = Array.from(dom.feed.querySelectorAll(".news-slide"));
    const targetEl = allSlides.find((el) => el.dataset.id === articleId);
    if (targetEl) {
      if (slideObserver) slideObserver.unobserve(targetEl);
      targetEl.remove();
    }

    if (!state.items.length) {
      renderFeed(true);
      return;
    }

    const remaining = dom.feed.querySelectorAll(".news-slide");
    remaining.forEach((el, newIdx) => {
      el.dataset.index = String(newIdx);
      const clusterBtn = el.querySelector(".cluster-btn");
      if (clusterBtn) clusterBtn.dataset.clusterIndex = String(newIdx);
    });

    const nextIdx =
      idx < state.activeIndex
        ? Math.max(0, state.activeIndex - 1)
        : Math.min(state.activeIndex, state.items.length - 1);

    const nextSlide = remaining[nextIdx];
    if (nextSlide) nextSlide.scrollIntoView({ behavior: "instant", block: "start" });
    onActiveIndexChanged(nextIdx);
  }

  function undoLastDislike() {
    const undo = state.lastDislikeUndo;
    if (!undo || !undo.item) return;
    state.lastDislikeUndo = null;
    const { item, index } = undo;

    if (state.preferences.reactions?.[item.id] === "dislike") {
      applyLocalDelta(item.keywords, item.category, item.source, item.topicKey, +1, true);
      delete state.preferences.reactions[item.id];
      state.preferences.updatedAt = Math.floor(Date.now() / 1000);
      item.reaction = null;
      persistPreferences();

      fetch("/api/reaction", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          articleId: item.id,
          reaction: "none",
          keywords: item.keywords || [],
          category: item.category || "",
          source: item.source || "",
          topicKey: item.topicKey || "",
        }),
      }).catch(() => {});
    }

    // Re-insert slide back at its previous index cleanly
    const insertIdx = Math.max(0, Math.min(index, state.items.length));
    if (!state.items.some((x) => x.id === item.id)) {
      state.items.splice(insertIdx, 0, item);
      const newSlide = renderSlideCard(item, insertIdx);
      const existingSlides = dom.feed.querySelectorAll(".news-slide");
      if (existingSlides[insertIdx]) {
        dom.feed.insertBefore(newSlide, existingSlides[insertIdx]);
      } else {
        dom.feed.appendChild(newSlide);
      }
      if (slideObserver) slideObserver.observe(newSlide);

      const allNow = dom.feed.querySelectorAll(".news-slide");
      allNow.forEach((el, i) => {
        el.dataset.index = String(i);
        const cb = el.querySelector(".cluster-btn");
        if (cb) cb.dataset.clusterIndex = String(i);
      });
      newSlide.scrollIntoView({ behavior: "instant", block: "start" });
      onActiveIndexChanged(insertIdx);
    }
    showToast("덜보기를 취소했습니다");
  }

  function sendReaction(targetReaction) {
    const item = state.items[state.activeIndex];
    if (!item) return;

    const prev = state.preferences.reactions?.[item.id] || null;
    const nextReaction = prev === targetReaction ? "none" : targetReaction;

    if (prev === "like") applyLocalDelta(item.keywords, item.category, item.source, item.topicKey, -1, false);
    else if (prev === "dislike") applyLocalDelta(item.keywords, item.category, item.source, item.topicKey, +1, true);

    if (nextReaction === "like") {
      state.preferences.reactions[item.id] = "like";
      applyLocalDelta(item.keywords, item.category, item.source, item.topicKey, +1, false);
    } else if (nextReaction === "dislike") {
      state.preferences.reactions[item.id] = "dislike";
      applyLocalDelta(item.keywords, item.category, item.source, item.topicKey, -1, true);
    } else {
      delete state.preferences.reactions[item.id];
    }

    state.preferences.updatedAt = Math.floor(Date.now() / 1000);
    item.reaction = nextReaction === "none" ? null : nextReaction;
    persistPreferences();
    syncRailForActiveSlide();

    if (nextReaction === "like") {
      const kwPreview = (item.keywords || []).slice(0, 2).map((k) => `#${k}`).join(" ");
      showToast(kwPreview ? `관심사에 반영됨 (${kwPreview})` : "좋아요 · 관심사에 반영됨");
    } else if (nextReaction === "dislike") {
      const dislikedId = item.id;
      state.lastDislikeUndo = { item: { ...item }, index: state.activeIndex };
      showToast("이 기사 숨김 · 유사 주제 후순위", "실행 취소", undoLastDislike, 4500);
      setTimeout(() => removeSlideById(dislikedId), 180);
    } else {
      showToast("관심사 표시를 취소했습니다");
    }

    fetch("/api/reaction", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        articleId: item.id,
        reaction: nextReaction,
        keywords: item.keywords || [],
        category: item.category || "",
        source: item.source || "",
        topicKey: item.topicKey || "",
      }),
    }).catch(() => {});
  }

  function toggleCurrentTranslation() {
    const item = state.items[state.activeIndex];
    if (!item || !item.translated) return;
    if (state.showOriginalIds.has(item.id)) state.showOriginalIds.delete(item.id);
    else state.showOriginalIds.add(item.id);
    replaceSlideElementById(item.id);
    syncRailForActiveSlide();
    showToast(state.showOriginalIds.has(item.id) ? "영문 원문으로 표시" : "한국어 번역으로 표시");
  }

  function toggleCurrentBookmark() {
    const item = state.items[state.activeIndex];
    if (!item) return;
    const idx = state.bookmarks.findIndex((b) => b.id === item.id);
    if (idx >= 0) {
      state.bookmarks.splice(idx, 1);
      showToast("저장에서 제거했습니다");
    } else {
      state.bookmarks.unshift({
        id: item.id,
        title: item.title,
        source: item.source,
        link: item.link,
        savedAt: Date.now(),
      });
      showToast("저장함에 추가했습니다");
    }
    persistBookmarks();
    syncRailForActiveSlide();
  }

  async function shareCurrentArticle() {
    const item = state.items[state.activeIndex];
    if (!item) return;
    const shareTitle = `[${item.source}] ${item.title}`;
    if (window.AndroidBridge && window.AndroidBridge.shareArticle) {
      window.AndroidBridge.shareArticle(shareTitle, item.link);
      return;
    }
    if (navigator.share) {
      try {
        await navigator.share({ title: shareTitle, text: item.summary || shareTitle, url: item.link });
        return;
      } catch {
        // user canceled or unsupported
      }
    }
    try {
      await navigator.clipboard.writeText(`${shareTitle}\n${item.link}`);
      showToast("제목과 링크를 복사했습니다");
    } catch {
      showToast("공유 기능을 사용할 수 없습니다");
    }
  }

  function openDrawer(name) {
    closeAllDrawers();
    state.openDrawer = name;
    stopTts();
    if (name === "bookmarks") {
      renderBookmarksDrawer();
      dom.bookmarksDrawer.classList.remove("hidden");
    } else if (name === "interests") {
      renderInterestsDrawer();
      dom.interestsDrawer.classList.remove("hidden");
    } else if (name === "related") {
      dom.relatedDrawer.classList.remove("hidden");
    }
    const activeSlide = dom.feed.querySelector(".news-slide.is-active");
    if (activeSlide) activeSlide.classList.add("is-paused");
  }

  function closeAllDrawers() {
    const wasInterests = state.openDrawer === "interests";
    state.openDrawer = null;
    dom.bookmarksDrawer.classList.add("hidden");
    dom.interestsDrawer.classList.add("hidden");
    dom.relatedDrawer.classList.add("hidden");

    if (wasInterests && state.interestsDirty) {
      state.interestsDirty = false;
      if (state.rawNews.length || state.rawCommunity.length) {
        computeViewFromRaw();
        showToast("수정된 설정·관심사를 피드에 반영했습니다");
      }
      return;
    }

    const activeSlide = dom.feed.querySelector(".news-slide.is-active");
    if (activeSlide) activeSlide.classList.toggle("is-paused", !isEffectivelyRunning());
    if (state.ttsEnabled && isEffectivelyRunning()) speakActiveSlide();
  }

  function applyInterestsToFeed() {
    state.interestsDirty = false;
    closeAllDrawers();
    if (state.rawNews.length || state.rawCommunity.length) {
      computeViewFromRaw();
      showToast("내 관심사 기준으로 피드를 전체 재정렬했습니다");
    }
  }

  function openRelatedDrawer(item) {
    const related = Array.isArray(item.relatedStories) ? item.relatedStories : [];
    if (!related.length) return;
    dom.relatedList.innerHTML = related
      .map(
        (r) => `
        <div class="bookmark-item">
          <a href="${escapeHtml(r.link)}" target="_blank" rel="noopener noreferrer">
            <span class="bm-source">${escapeHtml(r.source)} · ${escapeHtml(formatRelativeTime(r.publishedAt))}</span>
            <span class="bm-title">${escapeHtml(r.title)}</span>
          </a>
        </div>
      `
      )
      .join("");
    openDrawer("related");
  }

  function renderBookmarksDrawer() {
    if (!state.bookmarks.length) {
      dom.bookmarksList.innerHTML = `
        <div class="empty-bookmarks">
          아직 저장한 글이 없습니다.<br />
          오른쪽 저장 버튼을 눌러 관심 뉴스·이슈를 모아보세요.
        </div>
      `;
      return;
    }

    dom.bookmarksList.innerHTML = state.bookmarks
      .map(
        (b) => `
        <div class="bookmark-item">
          <a href="${escapeHtml(b.link)}" target="_blank" rel="noopener noreferrer">
            <span class="bm-source">${escapeHtml(b.source)}</span>
            <span class="bm-title">${escapeHtml(b.title)}</span>
          </a>
          <button class="bm-remove" type="button" data-remove-id="${escapeHtml(b.id)}">삭제</button>
        </div>
      `
      )
      .join("");

    dom.bookmarksList.querySelectorAll(".bm-remove").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.removeId;
        state.bookmarks = state.bookmarks.filter((b) => b.id !== id);
        persistBookmarks();
        renderBookmarksDrawer();
        syncRailForActiveSlide();
      });
    });
  }

  function renderSourcesToggleList() {
    if (!dom.sourcesToggleList) return;
    const allSources = new Set();
    for (const it of [...state.rawNews, ...state.rawCommunity]) {
      if (it.source) allSources.add(it.source);
    }
    for (const ds of state.preferences.disabledSources || []) {
      if (ds) allSources.add(ds);
    }
    const sorted = Array.from(allSources).sort((a, b) => a.localeCompare(b, "ko"));
    if (!sorted.length) {
      dom.sourcesToggleList.innerHTML = '<span class="setting-desc">출처 목록 불러오는 중...</span>';
      return;
    }
    const disabledSet = new Set(state.preferences.disabledSources || []);
    dom.sourcesToggleList.innerHTML = sorted
      .map(
        (src) => `
        <button class="source-chip ${disabledSet.has(src) ? "is-off" : ""}" type="button" data-source-toggle="${escapeHtml(src)}">
          ${escapeHtml(src)}
        </button>
      `
      )
      .join("");

    dom.sourcesToggleList.querySelectorAll("[data-source-toggle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const src = btn.dataset.sourceToggle;
        const ds = new Set(state.preferences.disabledSources || []);
        const nextDisabled = !ds.has(src);
        if (nextDisabled) ds.add(src);
        else ds.delete(src);
        state.preferences.disabledSources = Array.from(ds);
        state.preferences.updatedAt = Math.floor(Date.now() / 1000);
        state.interestsDirty = true;
        persistPreferences();
        renderSourcesToggleList();
        showToast(nextDisabled ? `${src} 출처 숨김 (닫으면 반영)` : `${src} 출처 다시 켜짐`);
        fetch("/api/preferences/toggle-source", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ source: src, disabled: nextDisabled }),
        }).catch(() => {});
      });
    });
  }

  function addCustomKeyword(weight) {
    if (!dom.inputCustomKw) return;
    const raw = dom.inputCustomKw.value.trim().replace(/^#+/, "");
    if (raw.length < 2) {
      showToast("2글자 이상 키워드를 입력해 주세요");
      return;
    }
    state.preferences.keywords[raw] = weight;
    state.preferences.updatedAt = Math.floor(Date.now() / 1000);
    state.interestsDirty = true;
    persistPreferences();
    dom.inputCustomKw.value = "";
    renderInterestsDrawer();
    showToast(weight > 0 ? `#${raw} 선호 키워드 등록됨` : `#${raw} 덜보기 키워드 등록됨`);
    fetch("/api/preferences/add-keyword", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keyword: raw, weight }),
    }).catch(() => {});
  }

  function syncSettingsControlsUi() {
    document.querySelectorAll("[data-max-age]").forEach((btn) => {
      const val = Number(btn.dataset.maxAge);
      const active = val === state.maxAgeHours;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-checked", String(active));
    });

    if (dom.btnToggleUnseen) {
      dom.btnToggleUnseen.classList.toggle("active", state.unseenFirst);
      dom.btnToggleUnseen.setAttribute("aria-pressed", String(state.unseenFirst));
      dom.btnToggleUnseen.textContent = state.unseenFirst ? "ON" : "OFF";
    }
    if (dom.seenStats) {
      const seenCount = Object.keys(state.seenMap).length;
      dom.seenStats.textContent = state.unseenFirst
        ? `이미 지나간 기사는 뒤로 미룹니다 (읽음 ${seenCount}건)`
        : `읽음 여부와 무관하게 정렬합니다 (읽음 ${seenCount}건)`;
    }
  }

  function renderInterestsDrawer() {
    syncIncomingModeUi();
    syncSettingsControlsUi();
    renderSourcesToggleList();

    const reactions = Object.values(state.preferences.reactions || {});
    const likes = reactions.filter((r) => r === "like").length;
    const dislikes = reactions.filter((r) => r === "dislike").length;
    dom.interestStats.textContent = `좋아요 ${likes}건 · 덜보기(숨김) ${dislikes}건 반영 중`;

    const kwEntries = Object.entries(state.preferences.keywords || {});
    const positive = kwEntries.filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 20);
    const negative = kwEntries.filter(([, v]) => v < 0).sort((a, b) => a[1] - b[1]).slice(0, 20);

    if (!positive.length && !negative.length) {
      dom.interestsBody.innerHTML = `
        <div class="empty-bookmarks">
          아직 기록된 관심 키워드가 없습니다.<br />
          위 입력창에 직접 추가하거나 <strong>좋아요 / 덜보기</strong>를 눌러보세요.
        </div>
      `;
      return;
    }

    let htmlStr = "";
    if (positive.length) {
      htmlStr += `
        <div class="interest-section">
          <div class="interest-section-title">선호 키워드 (우선 노출)</div>
          <div class="interest-chips">
            ${positive
              .map(
                ([kw, score]) => `
                <span class="interest-chip positive">
                  <span>#${escapeHtml(kw)}</span>
                  <span class="chip-score">+${score.toFixed(1)}</span>
                  <button class="chip-del" type="button" data-del-kw="${escapeHtml(kw)}" aria-label="${escapeHtml(kw)} 삭제">×</button>
                </span>
              `
              )
              .join("")}
          </div>
        </div>
      `;
    }

    if (negative.length) {
      htmlStr += `
        <div class="interest-section">
          <div class="interest-section-title">덜 보고 싶은 키워드 (노출 감소 · 후순위)</div>
          <div class="interest-chips">
            ${negative
              .map(
                ([kw, score]) => `
                <span class="interest-chip negative">
                  <span>#${escapeHtml(kw)}</span>
                  <span class="chip-score">${score.toFixed(1)}</span>
                  <button class="chip-del" type="button" data-del-kw="${escapeHtml(kw)}" aria-label="${escapeHtml(kw)} 삭제">×</button>
                </span>
              `
              )
              .join("")}
          </div>
        </div>
      `;
    }

    dom.interestsBody.innerHTML = htmlStr;
    dom.interestsBody.querySelectorAll(".chip-del").forEach((btn) => {
      btn.addEventListener("click", () => {
        const kw = btn.dataset.delKw;
        delete state.preferences.keywords[kw];
        state.preferences.updatedAt = Math.floor(Date.now() / 1000);
        state.interestsDirty = true;
        persistPreferences();
        renderInterestsDrawer();
        showToast(`#${kw} 키워드 제거됨 · 닫으면 피드에 반영`);
        fetch("/api/preferences/remove-keyword", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ keyword: kw }),
        }).catch(() => {});
      });
    });
  }

  function resetInterests() {
    state.preferences = emptyPreferences();
    state.interestsDirty = false;
    persistPreferences();
    renderInterestsDrawer();
    if (state.rawNews.length || state.rawCommunity.length) computeViewFromRaw();
    showToast("관심사 기록·출처 설정·숨긴 기사를 초기화했습니다");
    fetch("/api/preferences/reset", { method: "POST" }).catch(() => {});
  }

  function setMaxAgeHours(hours) {
    if (![0, 6, 24, 72].includes(hours) || hours === state.maxAgeHours) return;
    state.maxAgeHours = hours;
    try {
      localStorage.setItem(STORAGE_KEYS.maxAgeHours, String(hours));
    } catch {
      // ignore
    }
    syncSettingsControlsUi();
    if (state.rawNews.length || state.rawCommunity.length) computeViewFromRaw();
    const label = hours === 0 ? "전체 기간" : hours === 72 ? "최근 3일" : `최근 ${hours}시간`;
    showToast(`뉴스 기간 필터: ${label}`);
  }

  function toggleUnseenFirst() {
    state.unseenFirst = !state.unseenFirst;
    try {
      localStorage.setItem(STORAGE_KEYS.unseenFirst, String(state.unseenFirst));
    } catch {
      // ignore
    }
    syncSettingsControlsUi();
    if (state.rawNews.length || state.rawCommunity.length) computeViewFromRaw();
    showToast(state.unseenFirst ? "안 본 뉴스를 먼저 보여줍니다" : "읽음 구분 없이 기본 순서로 표시합니다");
  }

  function clearSeenHistory() {
    state.seenMap = {};
    persistSeenMap();
    syncSettingsControlsUi();
    if (state.rawNews.length || state.rawCommunity.length) computeViewFromRaw();
    showToast("읽음 기록을 초기화했습니다");
  }

  // --- In-App Auto-Updater (Android Bridge + Web Fallback) ---
  window.__onUpdateStatus = function (payloadStr) {
    let info;
    try {
      info = typeof payloadStr === "string" ? JSON.parse(payloadStr) : payloadStr;
    } catch {
      return;
    }
    if (!info || typeof info !== "object") return;
    const status = info.status;
    if (status === "checking") {
      if (dom.updateStatusText) dom.updateStatusText.textContent = "GitHub 릴리즈에서 최신 버전을 확인 중...";
    } else if (status === "available") {
      state.availableUpdate = info;
      if (dom.updateBanner) {
        dom.updateBanner.textContent = `v${info.versionName} 새 업데이트 있음 · 탭하여 설치`;
        dom.updateBanner.classList.remove("hidden");
      }
      if (dom.updateStatusText) {
        dom.updateStatusText.textContent = `새 버전 v${info.versionName} 사용 가능 (현재 v${APP_VERSION_NAME})`;
      }
      if (dom.btnInstallUpdate) {
        dom.btnInstallUpdate.textContent = `v${info.versionName} 다운로드 및 설치`;
        dom.btnInstallUpdate.classList.remove("hidden");
      }
    } else if (status === "up_to_date") {
      if (dom.updateBanner) dom.updateBanner.classList.add("hidden");
      if (dom.btnInstallUpdate) dom.btnInstallUpdate.classList.add("hidden");
      if (dom.updateStatusText) {
        dom.updateStatusText.textContent = `최신 버전입니다 (v${info.currentVersion || APP_VERSION_NAME})`;
      }
      if (info.interactive) showToast("이미 최신 버전입니다");
    } else if (status === "downloading") {
      const pct = Number(info.progress || 0);
      const txt = `업데이트 APK 다운로드 중... ${pct}%`;
      if (dom.updateStatusText) dom.updateStatusText.textContent = txt;
      if (dom.btnInstallUpdate) dom.btnInstallUpdate.textContent = txt;
      if (dom.updateBanner) dom.updateBanner.textContent = txt;
    } else if (status === "installing") {
      if (dom.updateStatusText) dom.updateStatusText.textContent = "설치 화면을 여는 중... '업데이트'를 눌러 주세요";
      if (dom.btnInstallUpdate) dom.btnInstallUpdate.textContent = "설치 창 열림";
    } else if (status === "permission_required") {
      showToast("설정을 켜신 뒤 다시 '설치' 버튼을 눌러 주세요");
      if (dom.updateStatusText) {
        dom.updateStatusText.textContent = "'이 출처의 앱 허용'을 켠 뒤 다시 설치를 눌러 주세요";
      }
    } else if (status === "error") {
      if (dom.updateStatusText) {
        dom.updateStatusText.textContent = `업데이트 확인 실패: ${info.message || "네트워크 오류"}`;
      }
      if (info.interactive) showToast("업데이트 확인에 실패했습니다");
    }
  };

  function checkForUpdates(interactive = false) {
    if (window.AndroidBridge && window.AndroidBridge.checkForUpdate) {
      window.AndroidBridge.checkForUpdate(Boolean(interactive));
      return;
    }
    if (interactive) {
      if (dom.updateStatusText) {
        dom.updateStatusText.textContent = `웹 프리뷰 v${APP_VERSION_NAME} (자동 업데이트는 안드로이드 앱에서 동작)`;
      }
      showToast("자동 업데이트는 안드로이드 APK에서 지원됩니다");
    }
  }

  function installAvailableUpdate() {
    if (!state.availableUpdate || !state.availableUpdate.apkUrl) {
      checkForUpdates(true);
      return;
    }
    if (window.AndroidBridge && window.AndroidBridge.downloadAndInstallUpdate) {
      window.AndroidBridge.downloadAndInstallUpdate(state.availableUpdate.apkUrl);
    }
  }

  function buildApiUrl(basePath) {
    const params = new URLSearchParams({
      mode: state.mode,
      category: activeCategory(),
      dedup: state.reduceDuplicates ? "1" : "0",
      raw: "1",
    });
    return `${basePath}?${params.toString()}`;
  }

  async function fetchServerPreferences() {
    try {
      const res = await fetch("/api/preferences");
      if (!res.ok) return;
      const serverPrefs = await res.json();
      if ((serverPrefs.updatedAt || 0) > (state.preferences.updatedAt || 0)) {
        state.preferences = { ...emptyPreferences(), ...serverPrefs };
        if (!Array.isArray(state.preferences.disabledSources)) state.preferences.disabledSources = [];
        persistPreferences();
      }
    } catch {
      // keep localStorage
    }
  }

  function syncIncomingModeUi() {
    const isAppend = state.incomingMode === "append";
    if (dom.optIncomingAppend) {
      dom.optIncomingAppend.classList.toggle("active", isAppend);
      dom.optIncomingAppend.setAttribute("aria-checked", String(isAppend));
    }
    if (dom.optIncomingBanner) {
      dom.optIncomingBanner.classList.toggle("active", !isAppend);
      dom.optIncomingBanner.setAttribute("aria-checked", String(!isAppend));
    }
    if (isAppend) dom.newBanner.classList.add("hidden");
  }

  function setIncomingMode(nextMode) {
    if (nextMode !== "append" && nextMode !== "banner") return;
    if (nextMode === state.incomingMode) return;
    state.incomingMode = nextMode;
    try {
      localStorage.setItem(STORAGE_KEYS.incomingMode, nextMode);
    } catch {
      // ignore
    }
    syncIncomingModeUi();
    showToast(
      nextMode === "append"
        ? "새 뉴스를 재생목록 뒤에 자동 추가합니다"
        : "새 뉴스 도착 시 상단 알림 배너로 표시합니다"
    );
  }

  function appendFreshToQueue(freshCandidates) {
    if (!freshCandidates || !freshCandidates.length) return 0;
    const cat = activeCategory();
    const existingIds = new Set(state.items.map((x) => x.id));
    const existingTopics = new Set(state.items.map((x) => x.topicKey || x.id));

    const toAppend = [];
    for (const rawItem of freshCandidates) {
      if (isArticleDisliked(rawItem)) continue;
      if (isSourceDisabled(rawItem.source)) continue;
      if (!passesAgeFilter(rawItem)) continue;
      if (cat !== "all" && rawItem.category !== cat) continue;
      if (existingIds.has(rawItem.id)) continue;
      const tk = rawItem.topicKey || rawItem.id;
      if (state.reduceDuplicates && existingTopics.has(tk)) continue;

      const enriched = { ...rawItem };
      enriched.interestScore = scoreArticleLocal(enriched);
      enriched.reaction = state.preferences.reactions?.[enriched.id] || null;
      enriched.isBreaking = isCurrentlyBreaking(enriched);
      existingIds.add(enriched.id);
      existingTopics.add(tk);
      state.newlyAddedIds.add(enriched.id);
      toAppend.push(enriched);
    }

    if (!toAppend.length) return 0;

    toAppend.sort((a, b) => {
      const aDem = isTopicDemoted(a) ? 1 : 0;
      const bDem = isTopicDemoted(b) ? 1 : 0;
      if (aDem !== bDem) return aDem - bDem;
      return (a.publishedAt || 0) - (b.publishedAt || 0);
    });

    const startIdx = state.items.length;
    const frag = document.createDocumentFragment();
    toAppend.forEach((item, offset) => {
      const idx = startIdx + offset;
      state.items.push(item);
      frag.appendChild(renderSlideCard(item, idx));
    });
    dom.feed.appendChild(frag);

    if (slideObserver) {
      for (let i = startIdx; i < state.items.length; i++) {
        const el = dom.feed.querySelector(`.news-slide[data-index="${i}"]`);
        if (el) slideObserver.observe(el);
      }
    }

    const total = state.items.length;
    dom.slideCounter.textContent = `${String(state.activeIndex + 1).padStart(2, "0")} / ${String(total).padStart(2, "0")}`;
    return toAppend.length;
  }

  let startupSyncTimer = null;
  let startupSyncTries = 0;

  async function fetchNews(forceRefresh = false, markIncomingNew = false, forceRebuild = false) {
    dom.btnRefresh.classList.add("spinning");
    try {
      const url = buildApiUrl(forceRefresh ? "/api/refresh" : "/api/news");
      const res = await fetch(url, { method: forceRefresh ? "POST" : "GET" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const nextNews = Array.isArray(data.rawNews) ? data.rawNews : [];
      const nextComm = Array.isArray(data.rawCommunity) ? data.rawCommunity : [];
      const allIncoming = [...nextNews, ...nextComm];

      const freshAll = allIncoming.filter((it) => !state.knownIds.has(it.id));
      const targetList = state.mode === "community" ? nextComm : nextNews;
      const freshInMode = targetList.filter((it) => !state.knownIds.has(it.id));
      allIncoming.forEach((it) => state.knownIds.add(it.id));

      const prevUpdatedAt = state.updatedAt;
      state.rawNews = nextNews;
      state.rawCommunity = nextComm;
      state.updatedAt = data.updatedAt || Math.floor(Date.now() / 1000);
      dom.newBanner.classList.add("hidden");

      const dataWasStale = prevUpdatedAt > 0 && (state.updatedAt - prevUpdatedAt) > 600;
      const shouldAppendOnly =
        forceRefresh &&
        !forceRebuild &&
        !dataWasStale &&
        state.incomingMode === "append" &&
        state.items.length > 8;

      if (shouldAppendOnly) {
        const added = appendFreshToQueue(freshInMode);
        if (added > 0) showToast(`새 소식 +${added}건 재생목록 뒤에 추가됨`);
        else showToast("새로운 소식이 없습니다 (최신 상태)");
        return;
      }

      if (markIncomingNew && freshAll.length > 0 && !forceRebuild) {
        state.newlyAddedIds.clear();
        freshAll.forEach((it) => state.newlyAddedIds.add(it.id));
      } else {
        state.newlyAddedIds.clear();
      }
      computeViewFromRaw();

      if (forceRefresh) {
        showToast(
          `웹 일괄 업데이트 완료 · 뉴스 ${nextNews.length}건 · 커뮤 ${nextComm.length}건 (표시 ${state.items.length}건)`,
          "",
          null,
          2800
        );
      } else if ((data.refreshing || state.items.length < 10) && startupSyncTries < 8) {
        // Engine is still completing Phase 1/2 live fetch — auto-sync smoothly in 2.5s
        startupSyncTries += 1;
        clearTimeout(startupSyncTimer);
        startupSyncTimer = setTimeout(() => {
          fetchNews(false, false, true);
        }, 2500);
      }
    } catch (err) {
      if (state.rawNews.length || state.rawCommunity.length) {
        computeViewFromRaw();
        if (forceRefresh) showToast("최신 캐시 기준으로 정렬했습니다");
      } else {
        console.error(err);
        showToast("데이터를 불러오지 못했습니다. 다시 시도해 주세요.");
      }
    } finally {
      dom.btnRefresh.classList.remove("spinning");
    }
  }

  async function runFullWebBatchUpdate() {
    closeAllDrawers();
    showToast("웹에서 31개 뉴스·커뮤니티 일괄 조회 중...", "", null, 4000);
    await fetchNews(true, false, true);
  }

  async function pollLiveStream() {
    try {
      const res = await fetch(buildApiUrl("/api/news"));
      if (!res.ok) return;
      const data = await res.json();
      const nextNews = Array.isArray(data.rawNews) ? data.rawNews : [];
      const nextComm = Array.isArray(data.rawCommunity) ? data.rawCommunity : [];
      const targetList = state.mode === "community" ? nextComm : nextNews;
      const fresh = targetList.filter((it) => !state.knownIds.has(it.id));
      if (!fresh.length) return;

      if (state.incomingMode === "append") {
        [...nextNews, ...nextComm].forEach((it) => state.knownIds.add(it.id));
        state.rawNews = nextNews;
        state.rawCommunity = nextComm;
        const added = appendFreshToQueue(fresh);
        if (added > 0) {
          const label = state.mode === "community" ? "새 이슈" : "새 뉴스";
          showToast(`${label} +${added}건 재생목록 뒤에 추가됨`);
        }
        return;
      }

      const label = state.mode === "community" ? "커뮤니티 새 이슈" : "실시간 새 뉴스";
      dom.newBanner.textContent = `${label} +${fresh.length}건 도착 · 보기`;
      dom.newBanner.classList.remove("hidden");
    } catch {
      // silent background check
    }
  }

  function switchMode(nextMode) {
    if (nextMode === state.mode) return;
    state.mode = nextMode;
    dom.tabMajor.classList.toggle("active", nextMode === "major");
    dom.tabMajor.setAttribute("aria-selected", String(nextMode === "major"));
    dom.tabLive.classList.toggle("active", nextMode === "live");
    dom.tabLive.setAttribute("aria-selected", String(nextMode === "live"));
    dom.tabCommunity.classList.toggle("active", nextMode === "community");
    dom.tabCommunity.setAttribute("aria-selected", String(nextMode === "community"));
    dom.categoryStrip.scrollTo({ left: 0, behavior: "instant" });
    computeViewFromRaw();
    const toastMsg =
      nextMode === "live"
        ? "실시간 전체 업데이트 뉴스 피드"
        : nextMode === "community"
        ? "커뮤니티 핫 이슈 피드"
        : "핵심 주요뉴스 피드";
    showToast(toastMsg);
  }

  function toggleDedup() {
    state.reduceDuplicates = !state.reduceDuplicates;
    try {
      localStorage.setItem(STORAGE_KEYS.dedup, String(state.reduceDuplicates));
    } catch {
      // ignore
    }
    computeViewFromRaw();
    showToast(
      state.reduceDuplicates
        ? `동일 주제 중복 노출을 줄입니다 (-${state.collapsedCount}건)`
        : "모든 항목을 중복 제한 없이 표시합니다"
    );
  }

  function tick(now) {
    if (!state.lastFrameTime) state.lastFrameTime = now;
    const delta = Math.min(200, now - state.lastFrameTime);
    state.lastFrameTime = now;

    if (isEffectivelyRunning() && !state.ttsEnabled) {
      state.elapsedMs += delta;
      const totalMs = state.intervalSec * 1000;
      if (state.elapsedMs >= totalMs) {
        state.elapsedMs = 0;
        goToIndex(state.activeIndex + 1);
      } else {
        updateProgressVisuals();
      }
    }
    requestAnimationFrame(tick);
  }

  function bindFeedGestures() {
    dom.feed.addEventListener("pointerdown", (e) => {
      if (e.target.closest("a, button, input")) return;
      pointerStart = { x: e.clientX, y: e.clientY, time: Date.now() };
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => {
        state.holdPaused = true;
        stopTts();
        dom.pauseIndicator.classList.remove("hidden");
        const activeSlide = dom.feed.querySelector(".news-slide.is-active");
        if (activeSlide) activeSlide.classList.add("is-paused");
        updateProgressVisuals();
      }, 180);
    });

    const releaseHold = (e) => {
      clearTimeout(holdTimer);
      if (state.holdPaused) {
        state.holdPaused = false;
        dom.pauseIndicator.classList.add("hidden");
        const activeSlide = dom.feed.querySelector(".news-slide.is-active");
        if (activeSlide) activeSlide.classList.toggle("is-paused", !isEffectivelyRunning());
        updateProgressVisuals();
        if (state.ttsEnabled && isEffectivelyRunning()) speakActiveSlide();
        pointerStart = null;
        return;
      }
      if (pointerStart && e && !e.target.closest("a, button, input")) {
        const dx = Math.abs(e.clientX - pointerStart.x);
        const dy = Math.abs(e.clientY - pointerStart.y);
        const dt = Date.now() - pointerStart.time;
        if (dx < 10 && dy < 10 && dt < 220) setAutoplay(!state.autoplay);
      }
      pointerStart = null;
    };

    dom.feed.addEventListener("pointerup", releaseHold);
    dom.feed.addEventListener("pointercancel", () => releaseHold(null));
    dom.feed.addEventListener("pointermove", (e) => {
      if (!pointerStart) return;
      if (Math.abs(e.clientY - pointerStart.y) > 12) clearTimeout(holdTimer);
    });

    dom.feed.addEventListener(
      "wheel",
      (e) => {
        if (Math.abs(e.deltaY) < 18) return;
        e.preventDefault();
        if (wheelLocked) return;
        wheelLocked = true;
        goToIndex(state.activeIndex + (e.deltaY > 0 ? 1 : -1));
        setTimeout(() => {
          wheelLocked = false;
        }, 380);
      },
      { passive: false }
    );
  }

  function bindEvents() {
    dom.tabMajor.addEventListener("click", () => switchMode("major"));
    dom.tabLive.addEventListener("click", () => switchMode("live"));
    dom.tabCommunity.addEventListener("click", () => switchMode("community"));

    dom.btnRefresh.addEventListener("click", () => fetchNews(true, true, false));
    dom.newBanner.addEventListener("click", () => fetchNews(false, true, true));
    if (dom.updateBanner) dom.updateBanner.addEventListener("click", installAvailableUpdate);
    dom.btnAutoplay.addEventListener("click", () => setAutoplay(!state.autoplay));
    dom.btnInterval.addEventListener("click", cycleInterval);
    if (dom.btnTts) dom.btnTts.addEventListener("click", toggleTts);
    dom.btnLike.addEventListener("click", () => sendReaction("like"));
    dom.btnDislike.addEventListener("click", () => sendReaction("dislike"));
    dom.btnTranslate.addEventListener("click", toggleCurrentTranslation);
    dom.btnSave.addEventListener("click", toggleCurrentBookmark);
    if (dom.btnShare) dom.btnShare.addEventListener("click", shareCurrentArticle);

    dom.btnBookmarks.addEventListener("click", () => openDrawer("bookmarks"));
    dom.btnInterests.addEventListener("click", () => openDrawer("interests"));
    dom.btnResetInterests.addEventListener("click", resetInterests);
    if (dom.btnApplyInterests) dom.btnApplyInterests.addEventListener("click", applyInterestsToFeed);
    if (dom.btnWebBatchUpdate) dom.btnWebBatchUpdate.addEventListener("click", runFullWebBatchUpdate);
    if (dom.optIncomingAppend) dom.optIncomingAppend.addEventListener("click", () => setIncomingMode("append"));
    if (dom.optIncomingBanner) dom.optIncomingBanner.addEventListener("click", () => setIncomingMode("banner"));

    document.querySelectorAll("[data-max-age]").forEach((btn) => {
      btn.addEventListener("click", () => setMaxAgeHours(Number(btn.dataset.maxAge)));
    });
    if (dom.btnToggleUnseen) dom.btnToggleUnseen.addEventListener("click", toggleUnseenFirst);
    if (dom.btnClearSeen) dom.btnClearSeen.addEventListener("click", clearSeenHistory);
    if (dom.btnAddKwLike) dom.btnAddKwLike.addEventListener("click", () => addCustomKeyword(4.0));
    if (dom.btnAddKwDislike) dom.btnAddKwDislike.addEventListener("click", () => addCustomKeyword(-4.0));
    if (dom.inputCustomKw) {
      dom.inputCustomKw.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          addCustomKeyword(4.0);
        }
      });
    }
    if (dom.btnCheckUpdate) dom.btnCheckUpdate.addEventListener("click", () => checkForUpdates(true));
    if (dom.btnInstallUpdate) dom.btnInstallUpdate.addEventListener("click", installAvailableUpdate);

    document.querySelectorAll("[data-close-drawer]").forEach((el) => {
      el.addEventListener("click", closeAllDrawers);
    });

    dom.btnPrev.addEventListener("click", () => goToIndex(state.activeIndex - 1));
    dom.btnNext.addEventListener("click", () => goToIndex(state.activeIndex + 1));

    document.addEventListener("click", (ev) => {
      const a = ev.target.closest(".bookmark-item a");
      if (a && window.AndroidBridge && window.AndroidBridge.openExternalUrl) {
        ev.preventDefault();
        window.AndroidBridge.openExternalUrl(a.href);
      }
    });

    window.addEventListener("keydown", (e) => {
      if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
      if (state.openDrawer) {
        if (e.key === "Escape") closeAllDrawers();
        return;
      }
      if (e.key === "ArrowDown" || e.key === "j") {
        e.preventDefault();
        goToIndex(state.activeIndex + 1);
      } else if (e.key === "ArrowUp" || e.key === "k") {
        e.preventDefault();
        goToIndex(state.activeIndex - 1);
      } else if (e.key === " ") {
        e.preventDefault();
        setAutoplay(!state.autoplay);
      } else if (e.key === "l" || e.key === "L") {
        sendReaction("like");
      } else if (e.key === "d" || e.key === "D") {
        sendReaction("dislike");
      } else if (e.key === "t" || e.key === "T") {
        toggleCurrentTranslation();
      } else if (e.key === "s" || e.key === "S") {
        toggleCurrentBookmark();
      } else if (e.key === "v" || e.key === "V") {
        toggleTts();
      }
    });

    document.addEventListener("visibilitychange", () => {
      state.tabHidden = document.hidden;
      if (document.hidden) stopTts();
      else if (state.ttsEnabled && isEffectivelyRunning()) speakActiveSlide();
    });

    bindFeedGestures();
  }

  let lastKeepScreenOn = null;
  function syncAndroidKeepScreenOn() {
    if (!window.AndroidBridge || !window.AndroidBridge.setKeepScreenOn) return;
    const shouldKeep = isEffectivelyRunning();
    if (shouldKeep !== lastKeepScreenOn) {
      lastKeepScreenOn = shouldKeep;
      window.AndroidBridge.setKeepScreenOn(shouldKeep);
    }
  }

  window.__handleAndroidBack = function () {
    if (state.openDrawer) {
      closeAllDrawers();
      return true;
    }
    return false;
  };

  async function init() {
    updateBadges();
    syncIncomingModeUi();
    syncSettingsControlsUi();
    renderCategoryStrip();
    bindEvents();
    await fetchServerPreferences();
    await fetchNews(false);
    setTimeout(() => checkForUpdates(false), 2500);
    setInterval(pollLiveStream, LIVE_POLL_MS);
    setInterval(syncAndroidKeepScreenOn, 1000);
    syncAndroidKeepScreenOn();
    requestAnimationFrame(tick);
  }

  init();
})();
