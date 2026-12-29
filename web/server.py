#!/usr/bin/env python3
"""
NewsShorts — Free Self-Hosted Real-Time Global & Korean Breaking News Shorts Server
Zero external dependencies (Python 3 stdlib only):
- Separates Top Headlines ('major') and Live Real-Time Stream ('live')
- Fetches 13 Korean & international RSS feeds in parallel every 60 seconds
- Auto-translates international English headlines & summaries to Korean (cached locally)
- Clusters same-topic stories to reduce repetitive topic exposure (with related stories list)
- Tracks user Like/Dislike interest profile locally (.cache/preferences.json) and ranks feeds
"""

from __future__ import annotations

import concurrent.futures
import email.utils
import hashlib
import html
import json
import math
import mimetypes
import os
import re
import threading
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections import Counter
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = BASE_DIR / "public"
CACHE_DIR = BASE_DIR / ".cache"
TRANSLATION_CACHE_FILE = CACHE_DIR / "translations.json"
PREFS_FILE = CACHE_DIR / "preferences.json"

PORT = int(os.environ.get("PORT", "8765"))
HOST = os.environ.get("HOST", "0.0.0.0")
# Faster 60-second background refresh for true real-time live stream
REFRESH_INTERVAL_SECONDS = int(os.environ.get("REFRESH_INTERVAL", "60"))
USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0 Safari/537.36"
)

# Curated real-time breaking news RSS feeds (Korean + Global English)
FEEDS: list[dict[str, Any]] = [
    {
        "id": "yonhap_all",
        "source": "연합뉴스",
        "url": "https://www.yna.co.kr/rss/news.xml",
        "lang": "ko",
        "region": "kr",
        "category": "kr",
        "limit": 16,
        "weight": 1.25,
        "accent": "#C81E2B",
    },
    {
        "id": "yonhap_intl",
        "source": "연합뉴스 국제",
        "url": "https://www.yna.co.kr/rss/international.xml",
        "lang": "ko",
        "region": "global",
        "category": "global",
        "limit": 14,
        "weight": 1.2,
        "accent": "#1F6FEB",
    },
    {
        "id": "yonhap_econ",
        "source": "연합뉴스 경제",
        "url": "https://www.yna.co.kr/rss/economy.xml",
        "lang": "ko",
        "region": "kr",
        "category": "economy",
        "limit": 10,
        "weight": 1.1,
        "accent": "#0E9F6E",
    },
    {
        "id": "sbs_news",
        "source": "SBS 뉴스",
        "url": "https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=01&plink=RSSREADER",
        "lang": "ko",
        "region": "kr",
        "category": "kr",
        "limit": 12,
        "weight": 1.15,
        "accent": "#2563EB",
    },
    {
        "id": "sbs_intl",
        "source": "SBS 국제",
        "url": "https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=07&plink=RSSREADER",
        "lang": "ko",
        "region": "global",
        "category": "global",
        "limit": 10,
        "weight": 1.15,
        "accent": "#0284C7",
    },
    {
        "id": "sbs_econ",
        "source": "SBS 경제",
        "url": "https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=02&plink=RSSREADER",
        "lang": "ko",
        "region": "kr",
        "category": "economy",
        "limit": 10,
        "weight": 1.05,
        "accent": "#059669",
    },
    {
        "id": "nyt_world",
        "source": "NYT World",
        "url": "https://rss.nytimes.com/services/xml/rss/nyt/World.xml",
        "lang": "en",
        "region": "global",
        "category": "global",
        "limit": 12,
        "weight": 1.35,
        "accent": "#D97706",
    },
    {
        "id": "bbc_world",
        "source": "BBC World",
        "url": "https://feeds.bbci.co.uk/news/world/rss.xml",
        "lang": "en",
        "region": "global",
        "category": "global",
        "limit": 12,
        "weight": 1.35,
        "accent": "#B91C1C",
    },
    {
        "id": "bbc_tech",
        "source": "BBC Tech",
        "url": "https://feeds.bbci.co.uk/news/technology/rss.xml",
        "lang": "en",
        "region": "global",
        "category": "economy",
        "limit": 8,
        "weight": 1.1,
        "accent": "#0D9488",
    },
    {
        "id": "guardian_world",
        "source": "The Guardian",
        "url": "https://www.theguardian.com/world/rss",
        "lang": "en",
        "region": "global",
        "category": "global",
        "limit": 10,
        "weight": 1.2,
        "accent": "#1D4ED8",
    },
    {
        "id": "france24",
        "source": "France 24",
        "url": "https://www.france24.com/en/rss",
        "lang": "en",
        "region": "global",
        "category": "global",
        "limit": 8,
        "weight": 1.1,
        "accent": "#0369A1",
    },
    {
        "id": "cnbc_world",
        "source": "CNBC World",
        "url": "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100727362",
        "lang": "en",
        "region": "global",
        "category": "economy",
        "limit": 10,
        "weight": 1.2,
        "accent": "#CA8A04",
    },
    {
        "id": "aljazeera",
        "source": "Al Jazeera",
        "url": "https://www.aljazeera.com/xml/rss/all.xml",
        "lang": "en",
        "region": "global",
        "category": "global",
        "limit": 9,
        "weight": 1.15,
        "accent": "#B45309",
    },
]

TAG_RE = re.compile(r"<[^>]+>")
WHITESPACE_RE = re.compile(r"\s+")
IMG_SRC_RE = re.compile(r'<img[^>]+src=["\']([^"\']+)["\']', re.IGNORECASE)
YONHAP_BYLINE_RE = re.compile(r"^\([^)]*연합뉴스\)\s*[^=]{0,30}=\s*")
BREAKING_PATTERNS = re.compile(
    r"(\[속보\]|\[긴급\]|\[1보\]|\[2보\]|\[종합\]|\bbreaking\b|\blive updates?\b|\burgent\b)",
    re.IGNORECASE,
)

# Korean & English stopwords for clean topic clustering & interest tracking
KO_STOPWORDS = {
    "속보", "긴급", "종합", "뉴스", "기자", "보도", "발표", "관련", "대해", "대한", "위해",
    "통해", "따라", "이후", "현재", "오늘", "어제", "내일", "올해", "내년", "지난해", "최근",
    "있다", "없다", "했다", "한다", "된다", "됐다", "하는", "되는", "있는", "없는", "것으로",
    "에서", "으로", "까지", "부터", "에게", "라며", "라고", "면서", "지만", "또는", "그리고",
    "이번", "모든", "가장", "다시", "계속", "이미", "아직", "매우", "정말", "실시간", "업데이트",
    "주요", "가운데", "측은", "밝혔다", "전했다", "말했다", "보였다", "나타났다", "알려졌다",
    "주장", "논란", "가능성", "예정", "계획", "진행", "시작", "종료", "결과", "상황", "문제",
    "세계", "글로벌", "국제", "국내", "정부", "당국", "관계자", "전문가", "현지", "시간",
    "이상", "이하", "약", "명", "건", "개", "일", "월", "년", "만", "억", "원", "달러",
    "1보", "2보", "3보", "단독", "영상", "포토", "그래픽", "인터뷰", "사설", "칼럼",
}

KO_PARTICLE_SUFFIXES = (
    "에서는", "으로는", "에게는", "부터는", "까지는", "이라는", "라고는",
    "에서", "으로", "에게", "부터", "까지", "처럼", "보다", "마저", "조차",
    "에는", "에도", "에만", "과의", "와의", "들의", "들은", "들을", "들이",
    "은", "는", "이", "가", "을", "를", "의", "에", "로", "와", "과", "도", "만", "들",
)

EN_STOPWORDS = {
    "the", "and", "for", "that", "with", "from", "this", "have", "will", "after",
    "over", "into", "about", "says", "said", "what", "when", "where", "which", "who",
    "live", "updates", "update", "breaking", "news", "world", "report", "reports",
    "more", "than", "some", "their", "they", "them", "been", "were", "being", "amid",
    "could", "would", "should", "against", "between", "under", "first", "after", "year",
    "years", "month", "week", "today", "officials", "leaders", "new", "top", "big",
}

TOKEN_RE = re.compile(r"[가-힣]{2,}|[A-Za-z][A-Za-z0-9]{1,}")


def clean_html(text: str, max_len: int = 230) -> str:
    if not text:
        return ""
    unescaped = html.unescape(text)
    stripped = TAG_RE.sub(" ", unescaped)
    normalized = WHITESPACE_RE.sub(" ", stripped).strip()
    normalized = YONHAP_BYLINE_RE.sub("", normalized).strip()
    if len(normalized) > max_len:
        cut = normalized[:max_len].rsplit(" ", 1)[0].rstrip(" ,.;:·")
        normalized = f"{cut}…"
    return normalized


def strip_ko_particle(word: str) -> str:
    if not re.match(r"^[가-힣]+$", word):
        return word
    for suf in KO_PARTICLE_SUFFIXES:
        if len(word) - len(suf) >= 2 and word.endswith(suf):
            return word[: -len(suf)]
    return word


def extract_keywords(title: str, summary: str = "", max_keywords: int = 6) -> list[str]:
    """Extract clean Korean/English topic keywords for clustering and interest tracking."""
    counts: Counter[str] = Counter()

    def scan(text: str, weight: int) -> None:
        for raw in TOKEN_RE.findall(text or ""):
            if re.match(r"^[가-힣]+$", raw):
                tok = strip_ko_particle(raw)
                if len(tok) < 2 or tok in KO_STOPWORDS:
                    continue
                counts[tok] += weight
            else:
                low = raw.lower()
                if len(low) < 2 or low in EN_STOPWORDS or low.isdigit():
                    continue
                display = raw.upper() if len(raw) <= 4 else raw.capitalize()
                counts[display] += weight

    scan(title, 3)
    scan(summary, 1)
    return [kw for kw, _ in counts.most_common(max_keywords)]


def parse_pub_date(date_str: str) -> float:
    if not date_str:
        return time.time() - 3600
    try:
        dt = email.utils.parsedate_to_datetime(date_str)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    except Exception:
        pass
    try:
        dt = datetime.fromisoformat(date_str.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    except Exception:
        return time.time() - 3600


def extract_image(item: ET.Element, raw_desc: str) -> str:
    candidates: list[tuple[int, str]] = []
    for el in item.iter():
        tag = el.tag.lower()
        url = el.attrib.get("url") or el.attrib.get("href") or ""
        if not url or not url.startswith("http"):
            continue
        if "content" in tag or "thumbnail" in tag:
            medium = el.attrib.get("medium", "").lower()
            mime = el.attrib.get("type", "").lower()
            if medium in ("", "image") and (not mime or mime.startswith("image/")):
                try:
                    w = int(el.attrib.get("width", "0"))
                except ValueError:
                    w = 0
                candidates.append((w, url))
        elif tag.endswith("enclosure"):
            mime = el.attrib.get("type", "").lower()
            if mime.startswith("image/") or re.search(r"\.(jpe?g|png|webp)(\?|$)", url, re.I):
                candidates.append((500, url))

    if candidates:
        candidates.sort(key=lambda x: x[0], reverse=True)
        best = candidates[0][1]
        if "ichef.bbci.co.uk/ace/standard/240/" in best:
            best = best.replace("/ace/standard/240/", "/ace/standard/800/")
        return best

    m = IMG_SRC_RE.search(raw_desc or "")
    if m and m.group(1).startswith("http"):
        return html.unescape(m.group(1))
    return ""


class TranslationStore:
    def __init__(self, cache_file: Path) -> None:
        self._lock = threading.Lock()
        self._cache_file = cache_file
        self._cache: dict[str, str] = {}
        self._dirty = False
        self._load()

    def _load(self) -> None:
        try:
            if self._cache_file.exists():
                data = json.loads(self._cache_file.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    self._cache = data
        except Exception:
            self._cache = {}

    def save(self) -> None:
        with self._lock:
            if not self._dirty:
                return
            try:
                CACHE_DIR.mkdir(parents=True, exist_ok=True)
                if len(self._cache) > 1500:
                    keys = list(self._cache.keys())[-1200:]
                    self._cache = {k: self._cache[k] for k in keys}
                self._cache_file.write_text(
                    json.dumps(self._cache, ensure_ascii=False),
                    encoding="utf-8",
                )
                self._dirty = False
            except Exception:
                pass

    def translate_en_to_ko(self, text: str) -> tuple[str, bool]:
        if not text:
            return "", False
        key = hashlib.sha1(text.encode("utf-8")).hexdigest()[:16]
        with self._lock:
            cached = self._cache.get(key)
        if cached:
            return cached, True

        try:
            q = urllib.parse.quote(text)
            url = (
                "https://translate.googleapis.com/translate_a/single"
                f"?client=gtx&sl=en&tl=ko&dt=t&q={q}"
            )
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=5) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            translated = "".join(seg[0] for seg in data[0] if seg and seg[0]).strip()
            if translated:
                with self._lock:
                    self._cache[key] = translated
                    self._dirty = True
                return translated, True
        except Exception:
            pass
        return text, False


class PreferenceStore:
    """Free local JSON persistence for user Like/Dislike interest tracking."""

    def __init__(self, prefs_file: Path) -> None:
        self._lock = threading.Lock()
        self._file = prefs_file
        self._data: dict[str, Any] = self._empty()
        self._load()

    @staticmethod
    def _empty() -> dict[str, Any]:
        return {
            "reactions": {},       # articleId -> "like" | "dislike"
            "keywords": {},        # keyword -> float score
            "categories": {},      # category -> float score
            "sources": {},         # source -> float score
            "dislikedTopics": {},  # topicKey -> timestamp
            "updatedAt": 0,
        }

    def _load(self) -> None:
        try:
            if self._file.exists():
                loaded = json.loads(self._file.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    base = self._empty()
                    base.update(loaded)
                    self._data = base
        except Exception:
            self._data = self._empty()

    def _save_locked(self) -> None:
        try:
            CACHE_DIR.mkdir(parents=True, exist_ok=True)
            self._file.write_text(
                json.dumps(self._data, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
        except Exception:
            pass

    def get(self) -> dict[str, Any]:
        with self._lock:
            return json.loads(json.dumps(self._data))

    def record_reaction(
        self,
        article_id: str,
        reaction: str,
        keywords: list[str],
        category: str,
        source: str,
        topic_key: str,
    ) -> dict[str, Any]:
        """Set or toggle reaction ('like', 'dislike', or 'none') and update interest weights."""
        with self._lock:
            reactions = self._data["reactions"]
            prev = reactions.get(article_id)

            # Revert previous reaction effect first
            if prev == "like":
                self._apply_delta_locked(keywords, category, source, topic_key, -1.0, was_dislike=False)
            elif prev == "dislike":
                self._apply_delta_locked(keywords, category, source, topic_key, +1.0, was_dislike=True)

            # Apply new reaction
            if reaction == "like":
                reactions[article_id] = "like"
                self._apply_delta_locked(keywords, category, source, topic_key, +1.0, was_dislike=False)
            elif reaction == "dislike":
                reactions[article_id] = "dislike"
                self._apply_delta_locked(keywords, category, source, topic_key, -1.0, was_dislike=True)
            else:
                reactions.pop(article_id, None)

            # Keep reaction history bounded
            if len(reactions) > 600:
                keys = list(reactions.keys())[-500:]
                self._data["reactions"] = {k: reactions[k] for k in keys}

            self._data["updatedAt"] = int(time.time())
            self._save_locked()
            return json.loads(json.dumps(self._data))

    def _apply_delta_locked(
        self,
        keywords: list[str],
        category: str,
        source: str,
        topic_key: str,
        sign: float,
        was_dislike: bool,
    ) -> None:
        # sign > 0 boosts interest, sign < 0 reduces interest
        kw_step = 2.0 if not was_dislike else 2.5
        cat_step = 0.8 if not was_dislike else 0.7
        src_step = 0.5 if not was_dislike else 0.6

        kw_map = self._data["keywords"]
        for kw in keywords[:6]:
            if not kw:
                continue
            val = round(kw_map.get(kw, 0.0) + sign * kw_step, 2)
            if abs(val) < 0.05:
                kw_map.pop(kw, None)
            else:
                kw_map[kw] = max(-15.0, min(15.0, val))

        if category:
            cat_map = self._data["categories"]
            val = round(cat_map.get(category, 0.0) + sign * cat_step, 2)
            if abs(val) < 0.05:
                cat_map.pop(category, None)
            else:
                cat_map[category] = max(-10.0, min(10.0, val))

        if source:
            src_map = self._data["sources"]
            val = round(src_map.get(source, 0.0) + sign * src_step, 2)
            if abs(val) < 0.05:
                src_map.pop(source, None)
            else:
                src_map[source] = max(-10.0, min(10.0, val))

        if topic_key:
            disliked_topics = self._data["dislikedTopics"]
            if sign < 0 and was_dislike:
                disliked_topics[topic_key] = int(time.time())
            elif sign > 0 and was_dislike:
                disliked_topics.pop(topic_key, None)

    def remove_keyword(self, keyword: str) -> dict[str, Any]:
        with self._lock:
            self._data["keywords"].pop(keyword, None)
            self._data["updatedAt"] = int(time.time())
            self._save_locked()
            return json.loads(json.dumps(self._data))

    def reset(self) -> dict[str, Any]:
        with self._lock:
            self._data = self._empty()
            self._data["updatedAt"] = int(time.time())
            self._save_locked()
            return json.loads(json.dumps(self._data))

    def score_article(self, item: dict[str, Any]) -> float:
        with self._lock:
            kw_map = self._data["keywords"]
            cat_map = self._data["categories"]
            src_map = self._data["sources"]
            disliked_topics = self._data["dislikedTopics"]
            reaction = self._data["reactions"].get(item["id"])

        score = 0.0
        for kw in item.get("keywords", []):
            score += kw_map.get(kw, 0.0)
        score += cat_map.get(item.get("category", ""), 0.0)
        score += src_map.get(item.get("source", ""), 0.0)

        if item.get("topicKey") in disliked_topics:
            score -= 6.0
        if reaction == "dislike":
            score -= 10.0
        return round(score, 2)


def cluster_by_topic(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """
    Group stories covering the same event/topic using keyword overlap.
    Attaches topicKey, clusterSize, and relatedStories to every representative story
    so repeated coverage of the same topic is collapsed cleanly.
    """
    clusters: list[dict[str, Any]] = []

    for item in items:
        kws = set(item.get("keywords", []))
        best_cluster = None
        best_sim = 0.0

        if kws:
            for cl in clusters:
                cl_kws = cl["keywords"]
                shared = kws & cl_kws
                if not shared:
                    continue
                union = kws | cl_kws
                jaccard = len(shared) / max(1, len(union))
                overlap_min = len(shared) / max(1, min(len(kws), len(cl_kws)))
                # Same topic if >= 2 shared topic tokens and strong overlap
                if (len(shared) >= 2 and (jaccard >= 0.28 or overlap_min >= 0.45)) or jaccard >= 0.45:
                    score = jaccard + overlap_min * 0.5
                    if score > best_sim:
                        best_sim = score
                        best_cluster = cl

        if best_cluster is not None:
            best_cluster["members"].append(item)
            best_cluster["keywords"].update(list(kws)[:4])
        else:
            clusters.append(
                {
                    "keywords": set(kws),
                    "members": [item],
                }
            )

    annotated: list[dict[str, Any]] = []
    for cl in clusters:
        members = cl["members"]
        # Pick the strongest representative for the cluster:
        # prefer having an image + higher outlet weight + fresher timestamp
        members.sort(
            key=lambda x: (
                1 if x.get("image") else 0,
                x.get("sourceWeight", 1.0),
                x.get("publishedAt", 0),
            ),
            reverse=True,
        )
        rep = members[0]
        # Stable topic key based on representative's top keywords
        top_kws = sorted(rep.get("keywords", [])[:3])
        topic_key = hashlib.sha1(("|".join(top_kws) or rep["id"]).encode("utf-8")).hexdigest()[:10]

        distinct_sources = {m["source"] for m in members}
        related = [
            {
                "id": m["id"],
                "source": m["source"],
                "title": m["title"],
                "link": m["link"],
                "publishedAt": m["publishedAt"],
            }
            for m in members[1:6]
        ]

        # Tag all members with topic metadata so dedup-off mode still knows cluster size
        for rank, m in enumerate(members):
            m["topicKey"] = topic_key
            m["clusterSize"] = len(members)
            m["clusterSources"] = len(distinct_sources)
            m["clusterRank"] = rank
            m["relatedStories"] = related if rank == 0 else []
            annotated.append(m)

    return annotated


class NewsAggregator:
    def __init__(self, prefs: PreferenceStore) -> None:
        self._lock = threading.Lock()
        self._items: list[dict[str, Any]] = []
        self._updated_at: float = 0.0
        self._refreshing: bool = False
        self._seen_first_at: dict[str, int] = {}
        self._translator = TranslationStore(TRANSLATION_CACHE_FILE)
        self._prefs = prefs

    def _fetch_single_feed(self, feed: dict[str, Any]) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        try:
            req = urllib.request.Request(feed["url"], headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=8) as resp:
                raw = resp.read()
            root = ET.fromstring(raw)
            items = root.findall(".//item")
            now = time.time()

            for item in items[: feed["limit"]]:
                raw_title = (item.findtext("title") or "").strip()
                link = (item.findtext("link") or "").strip()
                raw_desc = (item.findtext("description") or "").strip()
                pub_str = (item.findtext("pubDate") or "").strip()

                title = clean_html(raw_title, max_len=160)
                summary = clean_html(raw_desc, max_len=240)
                if not title or not link:
                    continue
                if summary == title:
                    summary = ""

                pub_ts = parse_pub_date(pub_str)
                if pub_ts > now + 300:
                    pub_ts = now

                image = extract_image(item, raw_desc)
                is_breaking = bool(BREAKING_PATTERNS.search(title)) or (now - pub_ts <= 2700)
                item_id = hashlib.sha1(f"{link}|{title}".encode("utf-8")).hexdigest()[:12]

                results.append(
                    {
                        "id": item_id,
                        "title": title,
                        "summary": summary,
                        "originalTitle": title,
                        "originalSummary": summary,
                        "link": link,
                        "image": image,
                        "source": feed["source"],
                        "sourceWeight": feed.get("weight", 1.0),
                        "feedId": feed["id"],
                        "lang": feed["lang"],
                        "region": feed["region"],
                        "category": feed["category"],
                        "accent": feed["accent"],
                        "publishedAt": int(pub_ts),
                        "isBreaking": is_breaking,
                        "translated": False,
                    }
                )
        except Exception as exc:
            print(f"[warn] feed {feed['id']} failed: {exc}", flush=True)
        return results

    def _translate_item(self, item: dict[str, Any]) -> dict[str, Any]:
        if item["lang"] != "en":
            return item
        if item["summary"]:
            combined = f"{item['originalTitle']}\n|||\n{item['originalSummary']}"
            tr, ok = self._translator.translate_en_to_ko(combined)
            if ok and "|||" in tr:
                parts = [p.strip() for p in tr.split("|||", 1)]
                item["title"] = parts[0] or item["originalTitle"]
                item["summary"] = parts[1] if len(parts) > 1 else item["originalSummary"]
                item["translated"] = True
                return item

        tr_title, ok1 = self._translator.translate_en_to_ko(item["originalTitle"])
        tr_sum, ok2 = (
            self._translator.translate_en_to_ko(item["originalSummary"])
            if item["originalSummary"]
            else ("", False)
        )
        item["title"] = tr_title
        item["summary"] = tr_sum
        item["translated"] = ok1 or ok2
        return item

    def refresh(self) -> None:
        with self._lock:
            if self._refreshing:
                return
            self._refreshing = True

        started = time.time()
        try:
            all_raw: list[dict[str, Any]] = []
            with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
                futs = [pool.submit(self._fetch_single_feed, f) for f in FEEDS]
                for fut in concurrent.futures.as_completed(futs):
                    all_raw.extend(fut.result())

            # Exact link / near-exact title dedup
            priority = {"global": 3, "economy": 2, "kr": 1}
            by_key: dict[str, dict[str, Any]] = {}
            for item in all_raw:
                norm_title = re.sub(r"[\W_]+", "", item["originalTitle"].lower())[:36]
                key = item["link"].split("?")[0]
                existing = by_key.get(key) or by_key.get(norm_title)
                if existing:
                    if priority.get(item["category"], 0) > priority.get(existing["category"], 0):
                        if not item["image"] and existing["image"]:
                            item["image"] = existing["image"]
                        by_key[key] = item
                        by_key[norm_title] = item
                    elif not existing["image"] and item["image"]:
                        existing["image"] = item["image"]
                else:
                    by_key[key] = item
                    by_key[norm_title] = item

            unique_map: dict[str, dict[str, Any]] = {}
            for item in by_key.values():
                unique_map[item["id"]] = item
            unique_items = list(unique_map.values())
            unique_items.sort(key=lambda x: x["publishedAt"], reverse=True)

            # Cap per language pool before translation
            kr_pool = [x for x in unique_items if x["lang"] == "ko"][:50]
            en_pool = [x for x in unique_items if x["lang"] == "en"][:45]

            with concurrent.futures.ThreadPoolExecutor(max_workers=8) as tpool:
                en_translated = list(tpool.map(self._translate_item, en_pool))
            self._translator.save()

            combined = kr_pool + en_translated
            now_int = int(time.time())
            for item in combined:
                item["keywords"] = extract_keywords(item["title"], item["summary"])
                if item["id"] not in self._seen_first_at:
                    self._seen_first_at[item["id"]] = now_int
                item["firstSeenAt"] = self._seen_first_at[item["id"]]

            # Keep seen_first_at bounded
            if len(self._seen_first_at) > 1000:
                recent_ids = {x["id"] for x in combined}
                self._seen_first_at = {
                    k: v for k, v in self._seen_first_at.items() if k in recent_ids
                }

            # Cluster articles covering the same topic
            clustered = cluster_by_topic(combined)

            with self._lock:
                self._items = clustered
                self._updated_at = time.time()

            elapsed = time.time() - started
            rep_count = sum(1 for x in clustered if x.get("clusterRank") == 0)
            print(
                f"[info] refreshed {len(clustered)} stories ({rep_count} unique topics; "
                f"kr={len(kr_pool)}, global_en={len(en_translated)}) in {elapsed:.2f}s",
                flush=True,
            )
        finally:
            with self._lock:
                self._refreshing = False

    def get_snapshot(
        self,
        mode: str = "major",
        category: str = "all",
        reduce_duplicates: bool = True,
        include_raw: bool = False,
    ) -> dict[str, Any]:
        with self._lock:
            all_items = [dict(x) for x in self._items]
            updated_at = self._updated_at
            refreshing = self._refreshing

        prefs_snapshot = self._prefs.get()
        reactions = prefs_snapshot.get("reactions", {})

        # Category filter
        if category == "kr":
            pool = [x for x in all_items if x["lang"] == "ko"]
        elif category == "en":
            pool = [x for x in all_items if x["lang"] == "en"]
        elif category == "global":
            pool = [x for x in all_items if x["region"] == "global"]
        elif category == "economy":
            pool = [x for x in all_items if x["category"] == "economy"]
        else:
            pool = all_items

        # Topic exposure reduction (keep only 1 representative per topic cluster when enabled)
        collapsed_count = 0
        if reduce_duplicates:
            filtered: list[dict[str, Any]] = []
            seen_topics: set[str] = set()
            # Sort so clusterRank == 0 comes first
            pool.sort(key=lambda x: (x.get("clusterRank", 0), -x.get("publishedAt", 0)))
            for item in pool:
                tk = item.get("topicKey") or item["id"]
                if tk in seen_topics:
                    collapsed_count += 1
                    continue
                seen_topics.add(tk)
                filtered.append(item)
            pool = filtered

        now = time.time()
        for item in pool:
            interest_score = self._prefs.score_article(item)
            item["interestScore"] = interest_score
            item["reaction"] = reactions.get(item["id"], None)

            age_hours = max(0.05, (now - item["publishedAt"]) / 3600.0)
            recency_decay = 1.0 / (1.0 + math.log1p(age_hours))

            # Major Headline Score: cross-outlet coverage + outlet authority + recency + breaking + interest
            major_score = (
                item.get("clusterSources", 1) * 3.2
                + (1.5 if item.get("isBreaking") else 0.0)
                + item.get("sourceWeight", 1.0) * 1.4
                + (0.8 if item.get("image") else 0.0)
                + recency_decay * 4.5
                + interest_score * 0.65
            )
            item["majorScore"] = round(major_score, 2)

        if mode == "live":
            # Live real-time feed: strictly newest first, while softly demoting strongly disliked topics
            pool.sort(
                key=lambda x: (
                    0 if x["interestScore"] <= -5.0 else 1,
                    x["publishedAt"],
                ),
                reverse=True,
            )
        else:
            # Major news feed: high-impact headlines first, balanced KR & Global
            pool.sort(key=lambda x: x["majorScore"], reverse=True)
            if category == "all":
                # Gentle interleave so both Korean & Global major headlines shine in top slots
                kr_major = [x for x in pool if x["lang"] == "ko"]
                en_major = [x for x in pool if x["lang"] == "en"]
                mixed: list[dict[str, Any]] = []
                i = j = 0
                while i < len(kr_major) or j < len(en_major):
                    if i < len(kr_major):
                        mixed.append(kr_major[i])
                        i += 1
                    if j < len(en_major):
                        mixed.append(en_major[j])
                        j += 1
                pool = mixed

        res: dict[str, Any] = {
            "mode": mode,
            "category": category,
            "reduceDuplicates": reduce_duplicates,
            "collapsedCount": collapsed_count,
            "items": pool,
            "updatedAt": int(updated_at),
            "refreshing": refreshing,
            "totalRaw": len(all_items),
        }
        if include_raw:
            res["rawItems"] = all_items
        return res


PREFS = PreferenceStore(PREFS_FILE)
AGGREGATOR = NewsAggregator(PREFS)


def background_refresher() -> None:
    while True:
        time.sleep(REFRESH_INTERVAL_SECONDS)
        AGGREGATOR.refresh()


class NewsShortsHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        return

    def _send_json(self, payload: dict[str, Any], status: int = 200) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0 or length > 100_000:
            return {}
        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw.decode("utf-8"))
            return parsed if isinstance(parsed, dict) else {}
        except Exception:
            return {}

    def _serve_static(self, rel_path: str) -> None:
        if rel_path == "/favicon.ico":
            self.send_response(204)
            self.end_headers()
            return
        if rel_path in ("", "/"):
            rel_path = "index.html"
        rel_path = rel_path.lstrip("/")
        target = (PUBLIC_DIR / rel_path).resolve()
        if not str(target).startswith(str(PUBLIC_DIR.resolve())) or not target.is_file():
            self.send_error(404, "Not Found")
            return
        content = target.read_bytes()
        mime, _ = mimetypes.guess_type(str(target))
        if not mime:
            mime = "application/octet-stream"
        if mime.startswith("text/") or mime in ("application/javascript", "application/json"):
            mime = f"{mime}; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(content)

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/news":
            qs = urllib.parse.parse_qs(parsed.query)
            mode = qs.get("mode", ["major"])[0]
            if mode not in ("major", "live"):
                mode = "major"
            category = qs.get("category", ["all"])[0]
            dedup = qs.get("dedup", ["1"])[0] not in ("0", "false", "off")
            include_raw = qs.get("raw", ["0"])[0] in ("1", "true")
            self._send_json(
                AGGREGATOR.get_snapshot(
                    mode=mode,
                    category=category,
                    reduce_duplicates=dedup,
                    include_raw=include_raw,
                )
            )
            return
        if parsed.path == "/api/preferences":
            self._send_json(PREFS.get())
            return
        if parsed.path == "/api/health":
            snap = AGGREGATOR.get_snapshot("major", "all", True)
            self._send_json(
                {
                    "ok": True,
                    "count": len(snap["items"]),
                    "totalRaw": snap["totalRaw"],
                    "updatedAt": snap["updatedAt"],
                }
            )
            return
        self._serve_static(parsed.path)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/refresh":
            AGGREGATOR.refresh()
            qs = urllib.parse.parse_qs(parsed.query)
            mode = qs.get("mode", ["major"])[0]
            category = qs.get("category", ["all"])[0]
            dedup = qs.get("dedup", ["1"])[0] not in ("0", "false", "off")
            self._send_json(AGGREGATOR.get_snapshot(mode=mode, category=category, reduce_duplicates=dedup))
            return
        if parsed.path == "/api/reaction":
            body = self._read_json_body()
            article_id = str(body.get("articleId", "")).strip()
            reaction = str(body.get("reaction", "none")).strip()
            if not article_id or reaction not in ("like", "dislike", "none"):
                self._send_json({"error": "invalid payload"}, status=400)
                return
            keywords = [str(k) for k in body.get("keywords", []) if k][:8]
            category = str(body.get("category", "")).strip()
            source = str(body.get("source", "")).strip()
            topic_key = str(body.get("topicKey", "")).strip()
            updated = PREFS.record_reaction(article_id, reaction, keywords, category, source, topic_key)
            self._send_json({"ok": True, "preferences": updated})
            return
        if parsed.path == "/api/preferences/remove-keyword":
            body = self._read_json_body()
            kw = str(body.get("keyword", "")).strip()
            updated = PREFS.remove_keyword(kw)
            self._send_json({"ok": True, "preferences": updated})
            return
        if parsed.path == "/api/preferences/reset":
            updated = PREFS.reset()
            self._send_json({"ok": True, "preferences": updated})
            return
        self.send_error(404, "Not Found")


def main() -> None:
    print("[info] NewsShorts v2 starting initial RSS fetch, clustering & translation...", flush=True)
    AGGREGATOR.refresh()
    t = threading.Thread(target=background_refresher, daemon=True)
    t.start()

    server = ThreadingHTTPServer((HOST, PORT), NewsShortsHandler)
    print(f"[ready] NewsShorts v2 running on http://{HOST}:{PORT}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[info] Shutting down NewsShorts server.")
        server.server_close()


if __name__ == "__main__":
    main()
