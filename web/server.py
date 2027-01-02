#!/usr/bin/env python3
"""
NewsShorts v1.1 — Real-Time Global & Korean News + Community Issues Shorts Server
Zero external dependencies (Python 3 stdlib only):
- 3 Primary Modes:
  1) 'major': Top cross-reported major headlines + user interest boost
  2) 'live': Broad real-time stream of ALL updating news (not only breaking/top)
  3) 'community': Trending issues from Arca.live, Dogdrip, Clien, GeekNews, Hacker News, Reddit
- Granular Categories:
  News: all, society, politics, economy, tech, science, global, culture
  Community: all, arca, reddit, tech_comm, kr_comm
- Same-topic exposure reduction (keyword clustering)
- Local Like/Dislike interest tracking (.cache/preferences.json)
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
REFRESH_INTERVAL_SECONDS = int(os.environ.get("REFRESH_INTERVAL", "60"))
USER_AGENT = (
    "Mozilla/5.0 (Linux; Android 15; SM-S918N) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36"
)

# Granular Korean & International News RSS Feeds
NEWS_FEEDS: list[dict[str, Any]] = [
    # Broad Live Updates (Korean)
    {"id": "yna_all", "source": "연합뉴스", "url": "https://www.yna.co.kr/rss/news.xml", "lang": "ko", "region": "kr", "category": "society", "limit": 24, "weight": 1.25, "accent": "#C81E2B"},
    {"id": "hani_all", "source": "한겨레", "url": "https://www.hani.co.kr/rss/", "lang": "ko", "region": "kr", "category": "society", "limit": 14, "weight": 1.1, "accent": "#0F766E"},
    # Society (사회)
    {"id": "yna_soc", "source": "연합뉴스 사회", "url": "https://www.yna.co.kr/rss/society.xml", "lang": "ko", "region": "kr", "category": "society", "limit": 14, "weight": 1.15, "accent": "#DC2626"},
    {"id": "sbs_soc", "source": "SBS 사회", "url": "https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=03&plink=RSSREADER", "lang": "ko", "region": "kr", "category": "society", "limit": 10, "weight": 1.1, "accent": "#2563EB"},
    {"id": "hani_soc", "source": "한겨레 사회", "url": "https://www.hani.co.kr/rss/society/", "lang": "ko", "region": "kr", "category": "society", "limit": 8, "weight": 1.05, "accent": "#0D9488"},
    # Politics (정치)
    {"id": "yna_pol", "source": "연합뉴스 정치", "url": "https://www.yna.co.kr/rss/politics.xml", "lang": "ko", "region": "kr", "category": "politics", "limit": 12, "weight": 1.15, "accent": "#4F46E5"},
    {"id": "sbs_pol", "source": "SBS 정치", "url": "https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=01&plink=RSSREADER", "lang": "ko", "region": "kr", "category": "politics", "limit": 10, "weight": 1.1, "accent": "#1D4ED8"},
    # Economy (경제)
    {"id": "yna_eco", "source": "연합뉴스 경제", "url": "https://www.yna.co.kr/rss/economy.xml", "lang": "ko", "region": "kr", "category": "economy", "limit": 12, "weight": 1.15, "accent": "#0E9F6E"},
    {"id": "sbs_eco", "source": "SBS 경제", "url": "https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=02&plink=RSSREADER", "lang": "ko", "region": "kr", "category": "economy", "limit": 9, "weight": 1.05, "accent": "#059669"},
    {"id": "mk_eco", "source": "매일경제", "url": "https://www.mk.co.kr/rss/30100041/", "lang": "ko", "region": "kr", "category": "economy", "limit": 10, "weight": 1.1, "accent": "#D97706"},
    {"id": "cnbc_world", "source": "CNBC World", "url": "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100727362", "lang": "en", "region": "global", "category": "economy", "limit": 9, "weight": 1.2, "accent": "#CA8A04"},
    # Tech (테크)
    {"id": "etnews", "source": "전자신문", "url": "http://rss.etnews.com/Section901.xml", "lang": "ko", "region": "kr", "category": "tech", "limit": 12, "weight": 1.15, "accent": "#0284C7"},
    {"id": "bbc_tech", "source": "BBC Tech", "url": "https://feeds.bbci.co.uk/news/technology/rss.xml", "lang": "en", "region": "global", "category": "tech", "limit": 8, "weight": 1.2, "accent": "#0891B2"},
    {"id": "nyt_tech", "source": "NYT Tech", "url": "https://rss.nytimes.com/services/xml/rss/nyt/Technology.xml", "lang": "en", "region": "global", "category": "tech", "limit": 8, "weight": 1.25, "accent": "#2563EB"},
    {"id": "verge", "source": "The Verge", "url": "https://www.theverge.com/rss/index.xml", "lang": "en", "region": "global", "category": "tech", "limit": 7, "weight": 1.15, "accent": "#E11D48"},
    {"id": "ars", "source": "Ars Technica", "url": "https://feeds.arstechnica.com/arstechnica/index", "lang": "en", "region": "global", "category": "tech", "limit": 7, "weight": 1.15, "accent": "#EA580C"},
    # Science (과학)
    {"id": "hani_sci", "source": "한겨레 과학", "url": "https://www.hani.co.kr/rss/science/", "lang": "ko", "region": "kr", "category": "science", "limit": 10, "weight": 1.15, "accent": "#0D9488"},
    {"id": "bbc_sci", "source": "BBC Science", "url": "https://feeds.bbci.co.uk/news/science_and_environment/rss.xml", "lang": "en", "region": "global", "category": "science", "limit": 9, "weight": 1.25, "accent": "#10B981"},
    {"id": "nyt_sci", "source": "NYT Science", "url": "https://rss.nytimes.com/services/xml/rss/nyt/Science.xml", "lang": "en", "region": "global", "category": "science", "limit": 8, "weight": 1.25, "accent": "#059669"},
    {"id": "scidaily", "source": "ScienceDaily", "url": "https://www.sciencedaily.com/rss/top/science.xml", "lang": "en", "region": "global", "category": "science", "limit": 8, "weight": 1.1, "accent": "#14B8A6"},
    # Global / International (국제)
    {"id": "yna_intl", "source": "연합뉴스 국제", "url": "https://www.yna.co.kr/rss/international.xml", "lang": "ko", "region": "global", "category": "global", "limit": 12, "weight": 1.25, "accent": "#1F6FEB"},
    {"id": "sbs_intl", "source": "SBS 국제", "url": "https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=07&plink=RSSREADER", "lang": "ko", "region": "global", "category": "global", "limit": 8, "weight": 1.15, "accent": "#0284C7"},
    {"id": "nyt_world", "source": "NYT World", "url": "https://rss.nytimes.com/services/xml/rss/nyt/World.xml", "lang": "en", "region": "global", "category": "global", "limit": 10, "weight": 1.35, "accent": "#D97706"},
    {"id": "bbc_world", "source": "BBC World", "url": "https://feeds.bbci.co.uk/news/world/rss.xml", "lang": "en", "region": "global", "category": "global", "limit": 10, "weight": 1.35, "accent": "#B91C1C"},
    {"id": "guardian", "source": "The Guardian", "url": "https://www.theguardian.com/world/rss", "lang": "en", "region": "global", "category": "global", "limit": 8, "weight": 1.2, "accent": "#1D4ED8"},
    {"id": "france24", "source": "France 24", "url": "https://www.france24.com/en/rss", "lang": "en", "region": "global", "category": "global", "limit": 7, "weight": 1.1, "accent": "#0369A1"},
    {"id": "aljazeera", "source": "Al Jazeera", "url": "https://www.aljazeera.com/xml/rss/all.xml", "lang": "en", "region": "global", "category": "global", "limit": 7, "weight": 1.15, "accent": "#B45309"},
    # Culture & Sports (문화·스포츠)
    {"id": "yna_cul", "source": "연합뉴스 문화", "url": "https://www.yna.co.kr/rss/culture.xml", "lang": "ko", "region": "kr", "category": "culture", "limit": 10, "weight": 1.05, "accent": "#DB2777"},
    {"id": "yna_spo", "source": "연합뉴스 스포츠", "url": "https://www.yna.co.kr/rss/sports.xml", "lang": "ko", "region": "kr", "category": "culture", "limit": 10, "weight": 1.05, "accent": "#EA580C"},
    {"id": "sbs_cul", "source": "SBS 문화", "url": "https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=08&plink=RSSREADER", "lang": "ko", "region": "kr", "category": "culture", "limit": 8, "weight": 1.0, "accent": "#E11D48"},
    {"id": "sbs_spo", "source": "SBS 스포츠", "url": "https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=09&plink=RSSREADER", "lang": "ko", "region": "kr", "category": "culture", "limit": 8, "weight": 1.0, "accent": "#F97316"},
]

CATEGORY_LABELS = {
    "society": "사회",
    "politics": "정치",
    "economy": "경제",
    "tech": "테크",
    "science": "과학",
    "global": "국제",
    "culture": "문화·스포츠",
    "arca": "아카라이브",
    "reddit": "레딧",
    "tech_comm": "테크커뮤",
    "kr_comm": "국내커뮤",
}

TAG_RE = re.compile(r"<[^>]+>")
WHITESPACE_RE = re.compile(r"\s+")
IMG_SRC_RE = re.compile(r'<img[^>]+src=["\']([^"\']+)["\']', re.IGNORECASE)
YONHAP_BYLINE_RE = re.compile(r"^\([^)]*연합뉴스\)\s*[^=]{0,30}=\s*")
BREAKING_PATTERNS = re.compile(
    r"(\[속보\]|\[긴급\]|\[1보\]|\[2보\]|\bbreaking\b|\burgent\b)",
    re.IGNORECASE,
)
BOILERPLATE_RE = re.compile(
    r"(무단\s*전재.*$|저작권\s*법.*$|ⓒ\s*[^\s]+.*$|\[사진\s*=[^\]]*\]|\[영상\s*=[^\]]*\]|Read more\.?$|Continue reading\.?$)",
    re.IGNORECASE,
)

KO_STOPWORDS = {
    "속보", "긴급", "종합", "뉴스", "기자", "보도", "발표", "관련", "대해", "대한", "위해",
    "통해", "따라", "이후", "현재", "오늘", "어제", "내일", "올해", "내년", "지난해", "최근",
    "있다", "없다", "했다", "한다", "된다", "됐다", "하는", "되는", "있는", "없는", "것으로",
    "에서", "으로", "까지", "부터", "에게", "라며", "라고", "면서", "지만", "또는", "그리고",
    "이번", "모든", "가장", "다시", "계속", "이미", "아직", "매우", "정말", "실시간", "업데이트",
    "주요", "가운데", "측은", "밝혔다", "전했다", "말했다", "보였다", "나타났다", "알려졌다",
    "주장", "논란", "가능성", "예정", "계획", "진행", "시작", "종료", "결과", "상황", "문제",
    "세계", "글로벌", "국제", "국내", "정부", "당국", "관계자", "전문가", "현지", "시간",
    "이상", "이하", "1보", "2보", "3보", "단독", "영상", "포토", "그래픽", "인터뷰", "근황",
    "사람", "진짜", "그냥", "이유", "정도", "생각", "이야기", "게시물", "댓글", "추천",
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
    "could", "would", "should", "against", "between", "under", "first", "year",
    "years", "month", "week", "today", "officials", "leaders", "new", "top", "big",
    "show", "hn", "ask", "reddit", "thread",
}

TOKEN_RE = re.compile(r"[가-힣]{2,}|[A-Za-z][A-Za-z0-9]{1,}")


def clean_html(text: str, max_len: int = 300) -> str:
    if not text:
        return ""
    unescaped = html.unescape(text)
    stripped = TAG_RE.sub(" ", unescaped)
    normalized = WHITESPACE_RE.sub(" ", stripped).strip()
    normalized = YONHAP_BYLINE_RE.sub("", normalized).strip()
    normalized = BOILERPLATE_RE.sub("", normalized).strip()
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


def http_get_text(url: str, timeout: int = 7, ua: str = USER_AGENT) -> str | None:
    try:
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": ua,
                "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8",
            },
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if 200 <= resp.status < 300:
                return resp.read().decode("utf-8", errors="ignore")
    except Exception:
        return None
    return None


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
                if len(self._cache) > 2500:
                    keys = list(self._cache.keys())[-2000:]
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
            body = http_get_text(url, timeout=5)
            if not body:
                return text, False
            data = json.loads(body)
            translated = "".join(seg[0] for seg in data[0] if seg and seg[0]).strip()
            if translated:
                with self._lock:
                    self._cache[key] = translated
                    self._dirty = True
                return translated, True
        except Exception:
            pass
        return text, False

    def translate_many_en_to_ko(self, texts: list[str]) -> dict[str, tuple[str, bool]]:
        """Batch-translate unique English strings (up to 6 per request) to avoid 429 rate limits."""
        out: dict[str, tuple[str, bool]] = {}
        missing: list[str] = []
        for t in texts:
            if not t:
                out[t] = ("", False)
                continue
            key = hashlib.sha1(t.encode("utf-8")).hexdigest()[:16]
            with self._lock:
                cached = self._cache.get(key)
            if cached:
                out[t] = (cached, True)
            elif t not in out:
                out[t] = (t, False)
                missing.append(t)

        # Process missing texts in gentle chunks (~1400 chars per HTTP call)
        idx = 0
        while idx < len(missing):
            chunk: list[str] = []
            total_len = 0
            while idx < len(missing) and len(chunk) < 6 and total_len + len(missing[idx]) < 1350:
                chunk.append(missing[idx])
                total_len += len(missing[idx]) + 12
                idx += 1
            if not chunk:
                chunk.append(missing[idx])
                idx += 1

            joined = "\n@@@@@\n".join(chunk)
            tr_joined, ok = self.translate_en_to_ko(joined)
            if ok:
                parts = [p.strip() for p in re.split(r"\s*@{4,6}\s*", tr_joined)]
                if len(parts) == len(chunk):
                    for orig, tr in zip(chunk, parts):
                        if tr:
                            key = hashlib.sha1(orig.encode("utf-8")).hexdigest()[:16]
                            with self._lock:
                                self._cache[key] = tr
                                self._dirty = True
                            out[orig] = (tr, True)
                    time.sleep(0.18)
                    continue
            # Fallback individually for this small chunk
            for orig in chunk:
                tr_one, ok_one = self.translate_en_to_ko(orig)
                out[orig] = (tr_one, ok_one)
                time.sleep(0.15)
        return out


class PreferenceStore:
    def __init__(self, prefs_file: Path) -> None:
        self._lock = threading.Lock()
        self._file = prefs_file
        self._data: dict[str, Any] = self._empty()
        self._load()

    @staticmethod
    def _empty() -> dict[str, Any]:
        return {
            "reactions": {},
            "keywords": {},
            "categories": {},
            "sources": {},
            "dislikedTopics": {},
            "disabledSources": [],
            "updatedAt": 0,
        }

    def _load(self) -> None:
        try:
            if self._file.exists():
                loaded = json.loads(self._file.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    base = self._empty()
                    base.update(loaded)
                    if not isinstance(base.get("disabledSources"), list):
                        base["disabledSources"] = []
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
        with self._lock:
            reactions = self._data["reactions"]
            prev = reactions.get(article_id)
            if prev == "like":
                self._apply_delta_locked(keywords, category, source, topic_key, -1.0, False)
            elif prev == "dislike":
                self._apply_delta_locked(keywords, category, source, topic_key, +1.0, True)

            if reaction == "like":
                reactions[article_id] = "like"
                self._apply_delta_locked(keywords, category, source, topic_key, +1.0, False)
            elif reaction == "dislike":
                reactions[article_id] = "dislike"
                self._apply_delta_locked(keywords, category, source, topic_key, -1.0, True)
            else:
                reactions.pop(article_id, None)

            if len(reactions) > 700:
                keys = list(reactions.keys())[-600:]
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

    def set_keyword(self, keyword: str, weight: float) -> dict[str, Any]:
        kw = keyword.strip().lstrip("#")
        if not kw:
            return self.get()
        with self._lock:
            val = round(max(-15.0, min(15.0, float(weight))), 2)
            if abs(val) < 0.05:
                self._data["keywords"].pop(kw, None)
            else:
                self._data["keywords"][kw] = val
            self._data["updatedAt"] = int(time.time())
            self._save_locked()
            return json.loads(json.dumps(self._data))

    def toggle_source(self, source: str, disabled: bool) -> dict[str, Any]:
        src = source.strip()
        if not src:
            return self.get()
        with self._lock:
            ds = list(self._data.get("disabledSources", []))
            if disabled and src not in ds:
                ds.append(src)
            elif not disabled and src in ds:
                ds.remove(src)
            self._data["disabledSources"] = ds
            self._data["updatedAt"] = int(time.time())
            self._save_locked()
            return json.loads(json.dumps(self._data))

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
                if (len(shared) >= 2 and (jaccard >= 0.28 or overlap_min >= 0.45)) or jaccard >= 0.45:
                    score = jaccard + overlap_min * 0.5
                    if score > best_sim:
                        best_sim = score
                        best_cluster = cl

        if best_cluster is not None:
            best_cluster["members"].append(item)
            best_cluster["keywords"].update(list(kws)[:4])
        else:
            clusters.append({"keywords": set(kws), "members": [item]})

    annotated: list[dict[str, Any]] = []
    for cl in clusters:
        members = cl["members"]
        members.sort(
            key=lambda x: (
                1 if x.get("image") else 0,
                x.get("sourceWeight", 1.0),
                x.get("publishedAt", 0),
            ),
            reverse=True,
        )
        rep = members[0]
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
        self._news_items: list[dict[str, Any]] = []
        self._community_items: list[dict[str, Any]] = []
        self._updated_at: float = 0.0
        self._refreshing: bool = False
        self._translator = TranslationStore(TRANSLATION_CACHE_FILE)
        self._prefs = prefs
        self._summary_cache: dict[str, dict[str, Any]] = {}

    def _make_item(
        self,
        *,
        title: str,
        summary: str,
        link: str,
        image: str,
        source: str,
        source_weight: float,
        feed_id: str,
        lang: str,
        region: str,
        category: str,
        accent: str,
        published_at: float,
        item_type: str = "news",
        is_breaking: bool = False,
        community_meta: str = "",
    ) -> dict[str, Any]:
        item_id = hashlib.sha1(f"{link}|{title}".encode("utf-8")).hexdigest()[:12]
        return {
            "id": item_id,
            "itemType": item_type,
            "title": title,
            "summary": summary,
            "originalTitle": title,
            "originalSummary": summary,
            "link": link,
            "image": image,
            "source": source,
            "sourceWeight": source_weight,
            "feedId": feed_id,
            "lang": lang,
            "region": region,
            "category": category,
            "categoryLabel": CATEGORY_LABELS.get(category, category),
            "accent": accent,
            "publishedAt": int(published_at),
            "isBreaking": is_breaking,
            "communityMeta": community_meta,
            "translated": False,
        }

    def _fetch_rss_feed(self, feed: dict[str, Any], item_type: str = "news") -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        raw_text = http_get_text(feed["url"], timeout=8)
        if not raw_text:
            return results
        try:
            root = ET.fromstring(raw_text.encode("utf-8"))
            items = root.findall(".//item")
            is_atom = False
            if not items:
                items = root.findall(".//{http://www.w3.org/2005/Atom}entry")
                is_atom = True
            now = time.time()

            for item in items[: feed["limit"]]:
                if is_atom:
                    ns = "{http://www.w3.org/2005/Atom}"
                    raw_title = (item.findtext(f"{ns}title") or "").strip()
                    link_el = item.find(f"{ns}link")
                    link = (link_el.attrib.get("href") if link_el is not None else "") or ""
                    raw_desc = (
                        item.findtext(f"{ns}summary")
                        or item.findtext(f"{ns}content")
                        or ""
                    ).strip()
                    pub_str = (
                        item.findtext(f"{ns}published")
                        or item.findtext(f"{ns}updated")
                        or ""
                    ).strip()
                else:
                    raw_title = (item.findtext("title") or "").strip()
                    link = (item.findtext("link") or "").strip()
                    desc_a = (item.findtext("description") or "").strip()
                    desc_b = (item.findtext("{http://purl.org/rss/1.0/modules/content/}encoded") or "").strip()
                    raw_desc = desc_b if len(desc_b) > len(desc_a) + 40 else (desc_a or desc_b)
                    pub_str = (
                        item.findtext("pubDate")
                        or item.findtext("{http://purl.org/dc/elements/1.1/}date")
                        or ""
                    ).strip()

                title = clean_html(raw_title, max_len=160)
                summary = clean_html(raw_desc, max_len=300)
                if not title or not link:
                    continue
                if summary == title:
                    summary = ""

                pub_ts = parse_pub_date(pub_str)
                if pub_ts > now + 300:
                    pub_ts = now

                image = extract_image(item, raw_desc)
                age_sec = max(0.0, now - pub_ts)
                is_breaking = (
                    item_type == "news"
                    and (
                        age_sec <= 1800
                        or (age_sec <= 10800 and bool(BREAKING_PATTERNS.search(title)))
                    )
                )
                results.append(
                    self._make_item(
                        title=title,
                        summary=summary,
                        link=link,
                        image=image,
                        source=feed["source"],
                        source_weight=feed.get("weight", 1.0),
                        feed_id=feed["id"],
                        lang=feed["lang"],
                        region=feed["region"],
                        category=feed["category"],
                        accent=feed["accent"],
                        published_at=pub_ts,
                        item_type=item_type,
                        is_breaking=is_breaking,
                    )
                )
        except Exception as exc:
            print(f"[warn] rss {feed['id']} failed: {exc}", flush=True)
        return results

    # --- Community Fetchers ---
    def _fetch_arca_live(self, limit: int = 18) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        body = http_get_text("https://arca.live/b/live", timeout=7)
        if not body:
            return results

        blocks = re.split(r'<div class="vrow hybrid', body)[1:]
        now = time.time()
        seen_ids: set[str] = set()

        for b in blocks:
            if "notice" in b[:90] or "col-ad" in b[:200]:
                continue
            title_m = re.search(
                r'<a[^>]*class="[^"]*hybrid-title[^"]*"[^>]*href="(/b/live/(\d+)[^"]*)"[^>]*>(.*?)</a>',
                b,
                re.S | re.I,
            )
            if not title_m:
                title_m = re.search(
                    r'<a[^>]*href="(/b/live/(\d+)[^"]*)"[^>]*class="[^"]*title[^"]*"[^>]*>(.*?)</a>',
                    b,
                    re.S | re.I,
                )
            if not title_m:
                continue
            href, post_id, raw_inner = title_m.group(1), title_m.group(2), title_m.group(3)
            if post_id in seen_ids:
                continue

            # Strip nested badge/comment spans before cleaning title
            cleaned_inner = re.sub(
                r'<span[^>]*class="[^"]*(?:badge|info|comment-count)[^"]*"[^>]*>.*?</span>',
                "",
                raw_inner,
                flags=re.S | re.I,
            )
            title = clean_html(cleaned_inner, max_len=140)
            title = re.sub(r"\s*\[\d+\]\s*$", "", title).strip()
            if len(title) < 3 or "광고" in title or "공지" in title:
                continue

            chan_m = re.search(r'<a[^>]*class="[^"]*badge[^"]*"[^>]*>(.*?)</a>', b, re.S | re.I)
            channel = clean_html(chan_m.group(1), max_len=30) if chan_m else "베스트"
            comment_m = re.search(r'class="comment-count"[^>]*>\[?(\d+)\]?', b, re.I)
            meta = f"{channel} · 댓글 {comment_m.group(1)}" if comment_m else f"{channel} 채널"

            tm = re.search(r'<time[^>]*datetime="([^"]+)"', b, re.I)
            pub_ts = parse_pub_date(tm.group(1)) if tm else (now - len(results) * 300)
            if pub_ts > now + 300:
                pub_ts = now

            im = re.search(r'<img[^>]+src="([^"]+)"', b, re.I)
            img = ""
            if im:
                u = html.unescape(im.group(1))
                if u.startswith("//"):
                    u = "https:" + u
                if u.startswith("http"):
                    img = u

            seen_ids.add(post_id)
            results.append(
                self._make_item(
                    title=title,
                    summary=f"아카라이브 실시간 베스트({channel} 채널)에서 주목받고 있는 화제 글입니다.",
                    link=f"https://arca.live{href.split('?')[0]}",
                    image=img,
                    source="아카라이브 베스트",
                    source_weight=1.15,
                    feed_id="arca_live",
                    lang="ko",
                    region="kr",
                    category="arca",
                    accent="#16A34A",
                    published_at=pub_ts,
                    item_type="community",
                    community_meta=meta,
                )
            )
            if len(results) >= limit:
                break
        return results

    def _fetch_dogdrip(self, limit: int = 12) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        body = http_get_text("https://www.dogdrip.net/dogdrip", timeout=7)
        if not body:
            return results
        now = time.time()
        seen: set[str] = set()
        for m in re.finditer(
            r'<a[^>]+href="(https://www\.dogdrip\.net/(\d+))"[^>]+class="[^"]*title-link[^"]*"[^>]*>(.*?)</a>',
            body,
            re.S | re.I,
        ):
            url, post_id, inner = m.group(1), m.group(2), m.group(3)
            if post_id in seen:
                continue
            title = clean_html(inner, max_len=140)
            if len(title) < 4 or "공지" in title or "이용 규칙" in title:
                continue
            seen.add(post_id)
            results.append(
                self._make_item(
                    title=title,
                    summary="개드립 인기 게시판에서 주목받고 있는 실시간 커뮤니티 이슈입니다.",
                    link=url,
                    image="",
                    source="개드립",
                    source_weight=1.05,
                    feed_id="dogdrip",
                    lang="ko",
                    region="kr",
                    category="kr_comm",
                    accent="#2563EB",
                    published_at=now - len(results) * 210,
                    item_type="community",
                    community_meta="인기글",
                )
            )
            if len(results) >= limit:
                break
        return results

    def _fetch_clien(self, limit: int = 10) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        body = http_get_text("https://www.clien.net/service/board/park", timeout=7)
        if not body:
            return results
        now = time.time()
        seen: set[str] = set()
        for m in re.finditer(r'<a[^>]+href="(/service/board/park/(\d+)[^"]*)"[^>]*>(.*?)</a>', body, re.S):
            href, post_id, inner = m.group(1), m.group(2), m.group(3)
            if post_id in seen:
                continue
            raw = clean_html(inner, max_len=160)
            if len(raw) < 10 or "공지" in raw or "이용규칙" in raw:
                continue
            title = re.sub(r"\s+\d{2}:\d{2}\s+.*$", "", raw).strip()
            title = re.sub(r"\s+\d{2}-\d{2}-\d{2}\s+.*$", "", title).strip()
            title = re.sub(r"\s+\d{2}-\d{2}\s+.*$", "", title).strip()
            title = re.sub(r"^\d{1,3}\s+", "", title).strip()
            title = re.sub(r"(?:\s+\d{1,4})+\s*$", "", title).strip()
            if len(title) < 5:
                continue
            seen.add(post_id)
            results.append(
                self._make_item(
                    title=title,
                    summary="클리앙 모두의공원에서 올라온 최신 화제 글입니다.",
                    link=f"https://www.clien.net{href.split('?')[0]}",
                    image="",
                    source="클리앙",
                    source_weight=1.0,
                    feed_id="clien_park",
                    lang="ko",
                    region="kr",
                    category="kr_comm",
                    accent="#475569",
                    published_at=now - len(results) * 200,
                    item_type="community",
                    community_meta="모두의공원",
                )
            )
            if len(results) >= limit:
                break
        return results

    def _fetch_hacker_news(self, limit: int = 14) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        ids_raw = http_get_text("https://hacker-news.firebaseio.com/v0/topstories.json", timeout=6)
        if not ids_raw:
            return results
        try:
            ids = json.loads(ids_raw)[:limit]
        except Exception:
            return results

        def load_item(story_id: int) -> dict[str, Any] | None:
            raw = http_get_text(f"https://hacker-news.firebaseio.com/v0/item/{story_id}.json", timeout=5)
            if not raw:
                return None
            try:
                d = json.loads(raw)
                title = (d.get("title") or "").strip()
                if not title:
                    return None
                hn_url = f"https://news.ycombinator.com/item?id={story_id}"
                link = d.get("url") or hn_url
                score = d.get("score", 0)
                comments = d.get("descendants", 0)
                domain = urllib.parse.urlparse(link).netloc.replace("www.", "")
                summary = f"Hacker News 인기 이슈 · 추천 {score} · 댓글 {comments}" + (f" · {domain}" if domain else "")
                return self._make_item(
                    title=title,
                    summary=summary,
                    link=hn_url,
                    image="",
                    source="Hacker News",
                    source_weight=1.25,
                    feed_id="hacker_news",
                    lang="en",
                    region="global",
                    category="tech_comm",
                    accent="#EA580C",
                    published_at=float(d.get("time") or time.time()),
                    item_type="community",
                    community_meta=f"▲ {score} · 댓글 {comments}",
                )
            except Exception:
                return None

        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            for item in pool.map(load_item, ids):
                if item:
                    results.append(item)
        return results

    def _fetch_reddit_sub(self, sub: str, limit: int = 8) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        raw = http_get_text(
            f"https://www.reddit.com/r/{sub}/hot.json?limit={limit}",
            timeout=6,
            ua="android:com.newsshorts.app:v1.1.0 (by /u/newsshorts)",
        )
        if not raw:
            return results
        try:
            children = json.loads(raw).get("data", {}).get("children", [])
            for ch in children:
                d = ch.get("data", {})
                if d.get("stickied") or d.get("over_18"):
                    continue
                title = clean_html(d.get("title", ""), max_len=160)
                if not title:
                    continue
                permalink = f"https://www.reddit.com{d.get('permalink', '')}"
                score = d.get("score", 0)
                comments = d.get("num_comments", 0)
                selftext = clean_html(d.get("selftext", ""), max_len=190)
                summary = selftext or f"Reddit r/{sub} 인기 토픽 · 추천 {score:,} · 댓글 {comments:,}"
                img = ""
                preview_imgs = d.get("preview", {}).get("images", [])
                if preview_imgs:
                    img = html.unescape(preview_imgs[0].get("source", {}).get("url", ""))
                results.append(
                    self._make_item(
                        title=title,
                        summary=summary,
                        link=permalink,
                        image=img if img.startswith("http") else "",
                        source=f"Reddit r/{sub}",
                        source_weight=1.2,
                        feed_id=f"reddit_{sub}",
                        lang="en",
                        region="global",
                        category="reddit",
                        accent="#FF4500",
                        published_at=float(d.get("created_utc") or time.time()),
                        item_type="community",
                        community_meta=f"▲ {score:,} · 댓글 {comments:,}",
                    )
                )
        except Exception:
            pass
        return results

    def _translate_item(self, item: dict[str, Any]) -> dict[str, Any]:
        if item["lang"] != "en":
            return item
        # For HN/Reddit where summary is already Korean stats, only translate title
        if item["summary"] and re.search(r"[가-힣]", item["summary"]):
            tr_title, ok = self._translator.translate_en_to_ko(item["originalTitle"])
            item["title"] = tr_title
            item["translated"] = ok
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

    def _dedup_exact(self, raw_items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        # Prefer more specific categories over generic society catch-all
        priority = {
            "science": 6,
            "tech": 5,
            "politics": 4,
            "economy": 4,
            "global": 3,
            "culture": 3,
            "society": 1,
        }
        by_key: dict[str, dict[str, Any]] = {}
        for item in raw_items:
            norm_title = re.sub(r"[\W_]+", "", item["originalTitle"].lower())[:36]
            key = re.sub(r"([?&])(utm_[^&]+|plink=[^&]+)&?", r"\1", item["link"]).rstrip("?&")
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
        return list(unique_map.values())

    def refresh(self) -> None:
        with self._lock:
            if self._refreshing:
                return
            self._refreshing = True

        started = time.time()
        try:
            raw_news: list[dict[str, Any]] = []
            raw_comm: list[dict[str, Any]] = []

            geeknews_feed = {
                "id": "geeknews",
                "source": "GeekNews",
                "url": "https://news.hada.io/rss/news",
                "lang": "ko",
                "region": "kr",
                "category": "tech_comm",
                "limit": 14,
                "weight": 1.25,
                "accent": "#0EA5E9",
            }

            with concurrent.futures.ThreadPoolExecutor(max_workers=14) as pool:
                news_futs = [pool.submit(self._fetch_rss_feed, f, "news") for f in NEWS_FEEDS]
                comm_futs = [
                    pool.submit(self._fetch_rss_feed, geeknews_feed, "community"),
                    pool.submit(self._fetch_arca_live, 18),
                    pool.submit(self._fetch_dogdrip, 12),
                    pool.submit(self._fetch_clien, 10),
                    pool.submit(self._fetch_hacker_news, 14),
                    pool.submit(self._fetch_reddit_sub, "worldnews", 8),
                    pool.submit(self._fetch_reddit_sub, "technology", 8),
                    pool.submit(self._fetch_reddit_sub, "science", 6),
                    pool.submit(self._fetch_reddit_sub, "korea", 6),
                ]
                for fut in concurrent.futures.as_completed(news_futs):
                    raw_news.extend(fut.result())
                for fut in concurrent.futures.as_completed(comm_futs):
                    raw_comm.extend(fut.result())

            # Process News
            unique_news = self._dedup_exact(raw_news)
            unique_news.sort(key=lambda x: x["publishedAt"], reverse=True)
            kr_news = [x for x in unique_news if x["lang"] == "ko"][:110]
            en_news = [x for x in unique_news if x["lang"] == "en"][:65]

            # Process Community
            unique_comm = self._dedup_exact(raw_comm)
            kr_comm = [x for x in unique_comm if x["lang"] == "ko"][:55]
            en_comm = [x for x in unique_comm if x["lang"] == "en"][:35]

            # Batch-translate EN news + EN community titles/summaries (avoids 429)
            to_translate: list[str] = []
            for it in en_news + en_comm:
                to_translate.append(it["originalTitle"])
                if it["originalSummary"] and not re.search(r"[가-힣]", it["originalSummary"]):
                    to_translate.append(it["originalSummary"])
            tr_map = self._translator.translate_many_en_to_ko(to_translate)
            for it in en_news + en_comm:
                tr_t, ok1 = tr_map.get(it["originalTitle"], (it["originalTitle"], False))
                it["title"] = tr_t
                ok2 = False
                if it["originalSummary"] and not re.search(r"[가-힣]", it["originalSummary"]):
                    tr_s, ok2 = tr_map.get(it["originalSummary"], (it["originalSummary"], False))
                    it["summary"] = tr_s
                it["translated"] = ok1 or ok2
            self._translator.save()

            all_news = kr_news + en_news
            for item in all_news:
                item["keywords"] = extract_keywords(item["title"], item["summary"])
            clustered_news = cluster_by_topic(all_news)

            all_comm = kr_comm + en_comm
            for item in all_comm:
                item["keywords"] = extract_keywords(item["title"], item["summary"])
            clustered_comm = cluster_by_topic(all_comm)

            with self._lock:
                self._news_items = clustered_news
                self._community_items = clustered_comm
                self._updated_at = time.time()

            elapsed = time.time() - started
            print(
                f"[info] v1.1 refreshed news={len(clustered_news)} (kr={len(kr_news)}, en={len(en_news)}) "
                f"community={len(clustered_comm)} (kr={len(kr_comm)}, en={len(en_comm)}) in {elapsed:.2f}s",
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
            news_copy = [dict(x) for x in self._news_items]
            comm_copy = [dict(x) for x in self._community_items]
            updated_at = self._updated_at
            refreshing = self._refreshing

        prefs_snapshot = self._prefs.get()
        reactions = prefs_snapshot.get("reactions", {})
        disliked_topics = prefs_snapshot.get("dislikedTopics", {})

        source_pool = comm_copy if mode == "community" else news_copy
        # Exclude articles the user explicitly disliked; keep raw lists intact for reset/restore
        source_pool = [x for x in source_pool if reactions.get(x["id"]) != "dislike"]
        if category != "all":
            pool = [x for x in source_pool if x["category"] == category]
        else:
            pool = list(source_pool)

        collapsed_count = 0
        if reduce_duplicates:
            filtered: list[dict[str, Any]] = []
            seen_topics: set[str] = set()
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
            i_score = self._prefs.score_article(item)
            item["interestScore"] = i_score
            item["reaction"] = reactions.get(item["id"], None)
            age_hours = max(0.05, (now - item["publishedAt"]) / 3600.0)
            recency_decay = 1.0 / (1.0 + math.log1p(age_hours))
            item["majorScore"] = round(
                item.get("clusterSources", 1) * 3.2
                + (1.5 if item.get("isBreaking") else 0.0)
                + item.get("sourceWeight", 1.0) * 1.4
                + (0.8 if item.get("image") else 0.0)
                + recency_decay * 4.5
                + i_score * 1.1,
                2,
            )

        def is_demoted(it: dict[str, Any]) -> bool:
            tk = it.get("topicKey")
            return bool(tk and tk in disliked_topics) or it["interestScore"] <= -2.0

        def interleave(items_list: list[dict[str, Any]], ko_per_en: int = 1) -> list[dict[str, Any]]:
            kr = [x for x in items_list if x["lang"] == "ko"]
            en = [x for x in items_list if x["lang"] == "en"]
            mixed: list[dict[str, Any]] = []
            i = j = 0
            while i < len(kr) or j < len(en):
                for _ in range(ko_per_en):
                    if i < len(kr):
                        mixed.append(kr[i])
                        i += 1
                if j < len(en):
                    mixed.append(en[j])
                    j += 1
            return mixed

        normal = [x for x in pool if not is_demoted(x)]
        demoted = [x for x in pool if is_demoted(x)]

        if mode == "live":
            normal.sort(key=lambda x: x["publishedAt"], reverse=True)
            demoted.sort(key=lambda x: (x["interestScore"], x["publishedAt"]), reverse=True)
            pool = normal + demoted
        elif mode == "community":
            normal.sort(key=lambda x: x["majorScore"], reverse=True)
            demoted.sort(key=lambda x: (x["interestScore"], x["majorScore"]), reverse=True)
            pool = interleave(normal, 2) + interleave(demoted, 2) if category == "all" else normal + demoted
        else:
            normal.sort(key=lambda x: x["majorScore"], reverse=True)
            demoted.sort(key=lambda x: (x["interestScore"], x["majorScore"]), reverse=True)
            pool = interleave(normal, 1) + interleave(demoted, 1) if category == "all" else normal + demoted

        res: dict[str, Any] = {
            "mode": mode,
            "category": category,
            "reduceDuplicates": reduce_duplicates,
            "collapsedCount": collapsed_count,
            "items": pool,
            "updatedAt": int(updated_at),
            "refreshing": refreshing,
            "totalNews": len(news_copy),
            "totalCommunity": len(comm_copy),
        }
        if include_raw:
            res["rawNews"] = news_copy
            res["rawCommunity"] = comm_copy
        return res

    def summarize_article(self, url: str, title: str = "", lang: str = "ko") -> dict[str, Any]:
        clean_url = (url or "").strip()
        if not clean_url.startswith(("http://", "https://")):
            return {"ok": False, "bullets": [], "lead": ""}

        with self._lock:
            cached = self._summary_cache.get(clean_url)
        if cached:
            return cached

        body = http_get_text(clean_url, timeout=7)
        if not body:
            return {"ok": False, "bullets": [], "lead": ""}

        # Extract meta og:description / description as reliable fallback
        meta_desc = ""
        for pat in (
            r'<meta[^>]+property=["\']og:description["\'][^>]+content=["\']([^"\']+)["\']',
            r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']og:description["\']',
            r'<meta[^>]+name=["\']description["\'][^>]+content=["\']([^"\']+)["\']',
            r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+name=["\']description["\']',
        ):
            m = re.search(pat, body, re.I)
            if m:
                cand = clean_html(m.group(1), max_len=280)
                if len(cand) >= 24:
                    meta_desc = cand
                    break

        # Strip non-content sections
        cleaned = re.sub(
            r"<(script|style|noscript|nav|header|footer|aside|form|iframe|svg)[^>]*>.*?</\1>",
            " ",
            body,
            flags=re.S | re.I,
        )
        # Prefer <article> or common article body containers if present
        article_m = re.search(r"<article[^>]*>(.*?)</article>", cleaned, re.S | re.I)
        region = article_m.group(1) if article_m and len(article_m.group(1)) > 200 else cleaned

        raw_paras = re.findall(r"<p[^>]*>(.*?)</p>", region, re.S | re.I)
        if len(raw_paras) < 2:
            raw_paras += re.findall(
                r'<div[^>]+class="[^"]*(?:article|content|post_content|view_content|fr-view|document)[^"]*"[^>]*>(.*?)</div>',
                cleaned,
                re.S | re.I,
            )

        skip_re = re.compile(
            r"(무단\s*전재|재배포\s*금지|저작권|구독하기|로그인|회원가입|댓글\s*\d+|광고|Copyright|All rights reserved|Subscribe|Sign up|Cookie|JavaScript|기자\s*=|뉴스레터)",
            re.I,
        )
        sentences: list[str] = []
        seen_s: set[str] = set()
        for p in raw_paras[:45]:
            txt = clean_html(p, max_len=600)
            if len(txt) < 22 or skip_re.search(txt):
                continue
            parts = re.split(r"(?<=[.!?다요])\s+", txt)
            for s in parts:
                s = s.strip()
                if len(s) < 22 or len(s) > 220:
                    continue
                if skip_re.search(s):
                    continue
                norm = re.sub(r"\W+", "", s.lower())[:40]
                if norm in seen_s:
                    continue
                seen_s.add(norm)
                sentences.append(s)
                if len(sentences) >= 24:
                    break
            if len(sentences) >= 24:
                break

        if not sentences and meta_desc:
            sentences = [meta_desc]

        if not sentences:
            return {"ok": False, "bullets": [], "lead": ""}

        title_kws = set(extract_keywords(title, ""))
        scored: list[tuple[float, int, str]] = []
        for idx, s in enumerate(sentences):
            s_kws = set(extract_keywords(s, ""))
            overlap = len(title_kws & s_kws)
            pos_bonus = 2.4 if idx == 0 else (1.5 if idx == 1 else (0.7 if idx <= 4 else 0.0))
            num_bonus = 0.8 if re.search(r"\d+(?:%|억|만|조|원|달러|명|건|년|월|일|\.\d+)", s) else 0.0
            quote_bonus = 0.5 if ('"' in s or "“" in s or "'" in s) else 0.0
            len_bonus = 0.6 if 40 <= len(s) <= 155 else 0.0
            score = overlap * 1.9 + pos_bonus + num_bonus + quote_bonus + len_bonus
            scored.append((score, idx, s))

        top_picks = sorted(scored, key=lambda x: x[0], reverse=True)[:3]
        top_picks.sort(key=lambda x: x[1])
        bullets = [x[2] for x in top_picks]

        translated = False
        needs_tr = (lang == "en") or (
            bullets and not any(re.search(r"[가-힣]", b) for b in bullets)
        )
        if needs_tr and bullets:
            tr_map = self._translator.translate_many_en_to_ko(bullets)
            new_bullets: list[str] = []
            for b in bullets:
                tr_b, ok = tr_map.get(b, (b, False))
                new_bullets.append(tr_b)
                if ok:
                    translated = True
            bullets = new_bullets
            if translated:
                self._translator.save()

        result = {
            "ok": True,
            "bullets": bullets,
            "lead": bullets[0] if bullets else meta_desc,
            "translated": translated,
        }
        with self._lock:
            if len(self._summary_cache) > 350:
                self._summary_cache.clear()
            self._summary_cache[clean_url] = result
        return result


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
            if mode not in ("major", "live", "community"):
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
        if parsed.path == "/api/article-summary":
            qs = urllib.parse.parse_qs(parsed.query)
            url = qs.get("url", [""])[0]
            title = qs.get("title", [""])[0]
            lang = qs.get("lang", ["ko"])[0]
            self._send_json(AGGREGATOR.summarize_article(url, title, lang))
            return
        if parsed.path == "/api/app-info":
            self._send_json({"versionCode": 6, "versionName": "1.5.0", "isAndroid": False})
            return
        if parsed.path == "/api/preferences":
            self._send_json(PREFS.get())
            return
        if parsed.path == "/api/health":
            snap = AGGREGATOR.get_snapshot("major", "all", True)
            self._send_json(
                {
                    "ok": True,
                    "news": snap["totalNews"],
                    "community": snap["totalCommunity"],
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
            if mode not in ("major", "live", "community"):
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
        if parsed.path == "/api/preferences/add-keyword":
            body = self._read_json_body()
            kw = str(body.get("keyword", "")).strip()
            weight = float(body.get("weight", 4.0))
            updated = PREFS.set_keyword(kw, weight)
            self._send_json({"ok": True, "preferences": updated})
            return
        if parsed.path == "/api/preferences/toggle-source":
            body = self._read_json_body()
            src = str(body.get("source", "")).strip()
            disabled = bool(body.get("disabled", False))
            updated = PREFS.toggle_source(src, disabled)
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
    print("[info] NewsShorts v1.4 starting broad news & community fetch...", flush=True)
    AGGREGATOR.refresh()
    t = threading.Thread(target=background_refresher, daemon=True)
    t.start()

    server = ThreadingHTTPServer((HOST, PORT), NewsShortsHandler)
    print(f"[ready] NewsShorts v1.4 running on http://{HOST}:{PORT}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[info] Shutting down NewsShorts server.")
        server.server_close()


if __name__ == "__main__":
    main()
