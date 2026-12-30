(() => {
  "use strict";

  const INTERVAL_PRESETS = [5, 8, 12, 15, 20];
  const RING_CIRCUMFERENCE = 119.38;
  const LIVE_POLL_MS = 45_000;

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
    bookmarks: "newsshorts_bookmarks_v1",
    preferences: "newsshorts_preferences_v1",
  };

  function loadIncomingMode() {
    try {
      const v = localStorage.getItem(STORAGE_KEYS.incomingMode);
      if (v === "banner" || v === "append") return v;
    } catch {
      // ignore
    }
    return "append"; // Default: playlist-style auto-append to back of queue
  }

  function emptyPreferences() {
    return {
      reactions: {},
      keywords: {},
      categories: {},
      sources: {},
      dislikedTopics: {},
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

  function loadLocalPreferences() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.preferences);
      if (!raw) return emptyPreferences();
      const parsed = JSON.parse(raw);
      return { ...emptyPreferences(), ...(parsed && typeof parsed === "object" ? parsed : {}) };
    } catch {
      return emptyPreferences();
    }
  }

  const state = {
    mode: "major", // "major" | "live" | "community"
    newsCategory: "all",
    commCategory: "all",
    reduceDuplicates: loadBool(STORAGE_KEYS.dedup, true),
    incomingMode: loadIncomingMode(), // "append" (default) | "banner"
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
    holdPaused: false,
    openDrawer: null,
    tabHidden: false,
    elapsedMs: 0,
    lastFrameTime: 0,
    showOriginalIds: new Set(),
    bookmarks: loadBookmarks(),
    preferences: loadLocalPreferences(),
    interestsDirty: false,
    toastTimer: null,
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
    btnLike: document.getElementById("btn-like"),
    likeLabel: document.getElementById("like-label"),
    btnDislike: document.getElementById("btn-dislike"),
    dislikeLabel: document.getElementById("dislike-label"),
    btnTranslate: document.getElementById("btn-translate"),
    translateCode: document.getElementById("translate-code"),
    translateLabel: document.getElementById("translate-label"),
    btnSave: document.getElementById("btn-save"),
    saveLabel: document.getElementById("save-label"),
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
    optIncomingAppend: document.getElementById("opt-incoming-append"),
    optIncomingBanner: document.getElementById("opt-incoming-banner"),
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

  function showToast(msg) {
    dom.toast.textContent = msg;
    dom.toast.classList.remove("hidden");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      dom.toast.classList.add("hidden");
    }, 1900);
  }

  function formatRelativeTime(epochSec) {
    if (!epochSec) return "방금 전";
    const diff = Math.max(0, Math.floor(Date.now() / 1000) - epochSec);
    if (diff < 60) return "방금 전";
    if (diff < 3600) return `${Math.floor(diff / 60)}분 전`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}시간 전`;
    return `${Math.floor(diff / 86400)}일 전`;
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

    const reactCount = Object.keys(state.preferences.reactions || {}).length;
    dom.interestBadge.textContent = String(reactCount);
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
    if (dedupBtn) {
      dedupBtn.addEventListener("click", toggleDedup);
    }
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
    for (const kw of item.keywords || []) score += prefs.keywords?.[kw] || 0;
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

  function computeViewFromRaw() {
    const base = state.mode === "community" ? state.rawCommunity : state.rawNews;
    // Exclude articles the user explicitly pressed "덜보기" on; similar topics stay eligible (demoted, not blocked)
    const sourcePool = base.filter((x) => !isArticleDisliked(x)).map((x) => ({ ...x }));
    const cat = activeCategory();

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

    if (state.mode === "live") {
      // Strictly newest-first for normal articles; disliked topics/keywords pushed to back
      normal.sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
      demoted.sort((a, b) => (b.interestScore - a.interestScore) || ((b.publishedAt || 0) - (a.publishedAt || 0)));
      pool = [...normal, ...demoted];
    } else if (state.mode === "community") {
      normal.sort((a, b) => b.majorScore - a.majorScore);
      demoted.sort((a, b) => (b.interestScore - a.interestScore) || (b.majorScore - a.majorScore));
      pool =
        cat === "all"
          ? [...interleaveByLang(normal, 2), ...interleaveByLang(demoted, 2)]
          : [...normal, ...demoted];
    } else {
      normal.sort((a, b) => b.majorScore - a.majorScore);
      demoted.sort((a, b) => (b.interestScore - a.interestScore) || (b.majorScore - a.majorScore));
      pool =
        cat === "all"
          ? [...interleaveByLang(normal, 1), ...interleaveByLang(demoted, 1)]
          : [...normal, ...demoted];
    }

    state.items = pool;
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
    const isInterestMatch = (item.interestScore || 0) >= 2.0;
    const isCommunity = item.itemType === "community";
    const relatedCount = Array.isArray(item.relatedStories) ? item.relatedStories.length : 0;
    const keywords = Array.isArray(item.keywords) ? item.keywords.slice(0, 3) : [];

    const content = document.createElement("div");
    content.className = "slide-content";
    content.innerHTML = `
      <div class="meta-line">
        ${isFresh ? '<span class="new-live-tag">NEW</span>' : ""}
        ${item.isBreaking ? '<span class="breaking-tag">속보</span>' : ""}
        ${item.categoryLabel ? `<span class="category-tag">${escapeHtml(item.categoryLabel)}</span>` : ""}
        ${isInterestMatch ? '<span class="interest-match-tag">관심 주제</span>' : ""}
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
        summaryText
          ? `<p class="story-summary ${isEnglishDisplayed ? "is-english" : ""}">${escapeHtml(summaryText)}</p>`
          : ""
      }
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
      if (window.AndroidBridge && window.AndroidBridge.openExternalUrl) {
        ev.preventDefault();
        window.AndroidBridge.openExternalUrl(item.link);
      }
    });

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

  function renderFeed(resetScroll = true) {
    if (slideObserver) slideObserver.disconnect();
    dom.feed.innerHTML = "";

    if (!state.items.length) {
      const emptySub =
        state.mode === "community" && activeCategory() === "reddit"
          ? "현재 네트워크에서 레딧 응답이 제한되었거나 로딩 중입니다. 잠시 후 새로고침해 주세요."
          : "오른쪽 상단 새로고침 버튼을 누르거나 다른 분야를 선택해 보세요.";
      dom.feed.innerHTML = `
        <div class="loading-slide">
          <p class="loading-title">표시할 항목이 없습니다</p>
          <p class="loading-sub">${escapeHtml(emptySub)}</p>
        </div>
      `;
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
        if (best && best.intersectionRatio >= 0.55) {
          const idx = Number(best.target.dataset.index);
          if (!Number.isNaN(idx) && idx !== state.activeIndex) {
            onActiveIndexChanged(idx);
          }
        }
      },
      { root: dom.feed, threshold: [0.55, 0.75] }
    );

    dom.feed.querySelectorAll(".news-slide").forEach((el) => slideObserver.observe(el));
    onActiveIndexChanged(Math.min(state.activeIndex, state.items.length - 1));
  }

  function onActiveIndexChanged(index) {
    state.activeIndex = index;
    state.elapsedMs = 0;

    const slides = dom.feed.querySelectorAll(".news-slide");
    slides.forEach((el, idx) => {
      const active = idx === index;
      el.classList.toggle("is-active", active);
      el.classList.toggle("is-paused", !isEffectivelyRunning());
    });

    const item = state.items[index];
    if (item && item.image) {
      dom.ambientBg.style.backgroundImage = `url("${item.image.replace(/"/g, '\\"')}")`;
    } else {
      dom.ambientBg.style.backgroundImage = "none";
    }

    const total = state.items.length;
    dom.slideCounter.textContent = `${String(index + 1).padStart(2, "0")} / ${String(total).padStart(2, "0")}`;
    syncRailForActiveSlide();
    updateProgressVisuals();
  }

  function syncRailForActiveSlide() {
    const item = state.items[state.activeIndex];
    dom.intervalValue.textContent = `${state.intervalSec}s`;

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
    const ratio = state.autoplay ? Math.min(1, state.elapsedMs / totalMs) : 0;
    dom.progressFill.style.width = `${(ratio * 100).toFixed(2)}%`;

    const offset = RING_CIRCUMFERENCE * (1 - ratio);
    dom.ringProgress.style.strokeDashoffset = `${offset.toFixed(2)}`;

    if (!state.autoplay) dom.autoplayLabel.textContent = "정지";
    else if (state.holdPaused) dom.autoplayLabel.textContent = "잠깐멈춤";
    else {
      const remain = Math.max(1, Math.ceil((totalMs - state.elapsedMs) / 1000));
      dom.autoplayLabel.textContent = `${remain}초`;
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
    if (!enabled) state.elapsedMs = 0;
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
      showToast("이 기사는 숨기고 유사 주제는 후순위로 미룹니다");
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
    const oldSlide = dom.feed.querySelector(`.news-slide[data-index="${state.activeIndex}"]`);
    if (oldSlide) {
      const replacement = renderSlideCard(item, state.activeIndex);
      replacement.classList.add("is-active");
      if (!isEffectivelyRunning()) replacement.classList.add("is-paused");
      oldSlide.replaceWith(replacement);
      if (slideObserver) slideObserver.observe(replacement);
    }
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

  function openDrawer(name) {
    closeAllDrawers();
    state.openDrawer = name;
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
        showToast("수정된 관심사를 피드에 반영했습니다");
      }
      return;
    }

    const activeSlide = dom.feed.querySelector(".news-slide.is-active");
    if (activeSlide) activeSlide.classList.toggle("is-paused", !isEffectivelyRunning());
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

  function renderInterestsDrawer() {
    const reactions = Object.values(state.preferences.reactions || {});
    const likes = reactions.filter((r) => r === "like").length;
    const dislikes = reactions.filter((r) => r === "dislike").length;
    dom.interestStats.textContent = `좋아요 ${likes}건 · 덜보기(숨김) ${dislikes}건 반영 중`;

    const kwEntries = Object.entries(state.preferences.keywords || {});
    const positive = kwEntries.filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 18);
    const negative = kwEntries.filter(([, v]) => v < 0).sort((a, b) => a[1] - b[1]).slice(0, 18);

    if (!positive.length && !negative.length) {
      dom.interestsBody.innerHTML = `
        <div class="empty-bookmarks">
          아직 기록된 관심사가 없습니다.<br />
          뉴스나 커뮤니티 이슈를 보며 <strong>좋아요 / 덜보기</strong>를 누르면<br />
          자동으로 관심 키워드를 학습해 피드에 반영합니다.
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
    showToast("관심사 기록과 숨긴 기사를 초기화했습니다");
    fetch("/api/preferences/reset", { method: "POST" }).catch(() => {});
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
    if (isAppend) {
      dom.newBanner.classList.add("hidden");
    }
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
      if (cat !== "all" && rawItem.category !== cat) continue;
      if (existingIds.has(rawItem.id)) continue;
      const tk = rawItem.topicKey || rawItem.id;
      if (state.reduceDuplicates && existingTopics.has(tk)) continue;

      const enriched = { ...rawItem };
      enriched.interestScore = scoreArticleLocal(enriched);
      enriched.reaction = state.preferences.reactions?.[enriched.id] || null;
      existingIds.add(enriched.id);
      existingTopics.add(tk);
      state.newlyAddedIds.add(enriched.id);
      toAppend.push(enriched);
    }

    if (!toAppend.length) return 0;

    // Queue normal items chronologically first, then demoted-topic items behind them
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
      const slideEl = renderSlideCard(item, idx);
      frag.appendChild(slideEl);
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

      state.rawNews = nextNews;
      state.rawCommunity = nextComm;
      state.updatedAt = data.updatedAt || Math.floor(Date.now() / 1000);
      dom.newBanner.classList.add("hidden");

      // In playlist-append mode during manual refresh, append newly arrived items to the back without interrupting playback
      if (forceRefresh && !forceRebuild && state.incomingMode === "append" && state.items.length > 0) {
        const added = appendFreshToQueue(freshInMode);
        if (added > 0) {
          showToast(`새 소식 +${added}건 재생목록 뒤에 추가됨`);
        } else {
          showToast("새로운 소식이 없습니다 (최신 상태)");
        }
        return;
      }

      if (markIncomingNew && freshAll.length > 0) {
        state.newlyAddedIds.clear();
        freshAll.forEach((it) => state.newlyAddedIds.add(it.id));
      } else {
        state.newlyAddedIds.clear();
      }
      computeViewFromRaw();

      if (forceRefresh) {
        const label =
          state.mode === "live" ? "실시간 뉴스" : state.mode === "community" ? "커뮤니티 이슈" : "주요뉴스";
        showToast(`${label} ${state.items.length}건 갱신 완료`);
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

      // Default mode: append newly arrived items silently to the back of the playlist queue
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

      // Optional banner mode: show clickable top banner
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

    if (isEffectivelyRunning()) {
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
      if (e.target.closest("a, button")) return;
      pointerStart = { x: e.clientX, y: e.clientY, time: Date.now() };
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => {
        state.holdPaused = true;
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
        pointerStart = null;
        return;
      }
      if (pointerStart && e && !e.target.closest("a, button")) {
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
    dom.btnAutoplay.addEventListener("click", () => setAutoplay(!state.autoplay));
    dom.btnInterval.addEventListener("click", cycleInterval);
    dom.btnLike.addEventListener("click", () => sendReaction("like"));
    dom.btnDislike.addEventListener("click", () => sendReaction("dislike"));
    dom.btnTranslate.addEventListener("click", toggleCurrentTranslation);
    dom.btnSave.addEventListener("click", toggleCurrentBookmark);

    dom.btnBookmarks.addEventListener("click", () => openDrawer("bookmarks"));
    dom.btnInterests.addEventListener("click", () => openDrawer("interests"));
    dom.btnResetInterests.addEventListener("click", resetInterests);
    if (dom.btnApplyInterests) {
      dom.btnApplyInterests.addEventListener("click", applyInterestsToFeed);
    }
    if (dom.optIncomingAppend) {
      dom.optIncomingAppend.addEventListener("click", () => setIncomingMode("append"));
    }
    if (dom.optIncomingBanner) {
      dom.optIncomingBanner.addEventListener("click", () => setIncomingMode("banner"));
    }
    document.querySelectorAll("[data-close-drawer]").forEach((el) => {
      el.addEventListener("click", closeAllDrawers);
    });

    dom.btnPrev.addEventListener("click", () => goToIndex(state.activeIndex - 1));
    dom.btnNext.addEventListener("click", () => goToIndex(state.activeIndex + 1));

    // Delegate drawer external links to Android Chrome Custom Tabs when inside APK
    document.addEventListener("click", (ev) => {
      const a = ev.target.closest(".bookmark-item a");
      if (a && window.AndroidBridge && window.AndroidBridge.openExternalUrl) {
        ev.preventDefault();
        window.AndroidBridge.openExternalUrl(a.href);
      }
    });

    window.addEventListener("keydown", (e) => {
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
      }
    });

    document.addEventListener("visibilitychange", () => {
      state.tabHidden = document.hidden;
    });

    bindFeedGestures();
  }

  // Android Native Bridge integrations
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
    renderCategoryStrip();
    bindEvents();
    await fetchServerPreferences();
    await fetchNews(false);
    setInterval(pollLiveStream, LIVE_POLL_MS);
    setInterval(syncAndroidKeepScreenOn, 1000);
    syncAndroidKeepScreenOn();
    requestAnimationFrame(tick);
  }

  init();
})();
