package com.newsshorts.app

import android.content.Context
import android.text.Html
import android.util.Xml
import org.json.JSONArray
import org.json.JSONObject
import org.xmlpull.v1.XmlPullParser
import java.io.File
import java.io.StringReader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round

data class FeedSpec(
    val id: String,
    val source: String,
    val url: String,
    val lang: String,
    val region: String,
    val category: String,
    val limit: Int,
    val weight: Double,
    val accent: String
)

data class RelatedStory(
    val id: String,
    val source: String,
    val title: String,
    val link: String,
    val publishedAt: Long
)

data class NewsArticle(
    val id: String,
    val itemType: String = "news",
    var title: String,
    var summary: String,
    val originalTitle: String,
    val originalSummary: String,
    val link: String,
    var image: String,
    val source: String,
    val sourceWeight: Double,
    val feedId: String,
    val lang: String,
    val region: String,
    val category: String,
    val categoryLabel: String,
    val accent: String,
    val publishedAt: Long,
    val isBreaking: Boolean,
    val communityMeta: String = "",
    var translated: Boolean = false,
    var keywords: List<String> = emptyList(),
    var topicKey: String = "",
    var clusterSize: Int = 1,
    var clusterSources: Int = 1,
    var clusterRank: Int = 0,
    var relatedStories: List<RelatedStory> = emptyList(),
    var interestScore: Double = 0.0,
    var majorScore: Double = 0.0,
    var reaction: String? = null
) {
    fun toJson(): JSONObject {
        val obj = JSONObject()
        obj.put("id", id)
        obj.put("itemType", itemType)
        obj.put("title", title)
        obj.put("summary", summary)
        obj.put("originalTitle", originalTitle)
        obj.put("originalSummary", originalSummary)
        obj.put("link", link)
        obj.put("image", image)
        obj.put("source", source)
        obj.put("sourceWeight", sourceWeight)
        obj.put("feedId", feedId)
        obj.put("lang", lang)
        obj.put("region", region)
        obj.put("category", category)
        obj.put("categoryLabel", categoryLabel)
        obj.put("accent", accent)
        obj.put("publishedAt", publishedAt)
        obj.put("isBreaking", isBreaking)
        obj.put("communityMeta", communityMeta)
        obj.put("translated", translated)
        obj.put("keywords", JSONArray(keywords))
        obj.put("topicKey", topicKey)
        obj.put("clusterSize", clusterSize)
        obj.put("clusterSources", clusterSources)
        obj.put("clusterRank", clusterRank)
        obj.put("interestScore", interestScore)
        obj.put("majorScore", majorScore)
        if (reaction != null) obj.put("reaction", reaction) else obj.put("reaction", JSONObject.NULL)

        val relArr = JSONArray()
        for (r in relatedStories) {
            relArr.put(
                JSONObject().apply {
                    put("id", r.id)
                    put("source", r.source)
                    put("title", r.title)
                    put("link", r.link)
                    put("publishedAt", r.publishedAt)
                }
            )
        }
        obj.put("relatedStories", relArr)
        return obj
    }

    companion object {
        fun fromJson(obj: JSONObject): NewsArticle {
            val kwList = mutableListOf<String>()
            obj.optJSONArray("keywords")?.let { arr ->
                for (i in 0 until arr.length()) kwList.add(arr.optString(i))
            }
            val relList = mutableListOf<RelatedStory>()
            obj.optJSONArray("relatedStories")?.let { arr ->
                for (i in 0 until arr.length()) {
                    val r = arr.optJSONObject(i) ?: continue
                    relList.add(
                        RelatedStory(
                            id = r.optString("id"),
                            source = r.optString("source"),
                            title = r.optString("title"),
                            link = r.optString("link"),
                            publishedAt = r.optLong("publishedAt")
                        )
                    )
                }
            }
            val cat = obj.optString("category", "society")
            return NewsArticle(
                id = obj.optString("id"),
                itemType = obj.optString("itemType", "news"),
                title = obj.optString("title"),
                summary = obj.optString("summary"),
                originalTitle = obj.optString("originalTitle"),
                originalSummary = obj.optString("originalSummary"),
                link = obj.optString("link"),
                image = obj.optString("image"),
                source = obj.optString("source"),
                sourceWeight = obj.optDouble("sourceWeight", 1.0),
                feedId = obj.optString("feedId"),
                lang = obj.optString("lang", "ko"),
                region = obj.optString("region", "kr"),
                category = cat,
                categoryLabel = obj.optString("categoryLabel", cat),
                accent = obj.optString("accent", "#E12D39"),
                publishedAt = obj.optLong("publishedAt"),
                isBreaking = obj.optBoolean("isBreaking"),
                communityMeta = obj.optString("communityMeta", ""),
                translated = obj.optBoolean("translated"),
                keywords = kwList,
                topicKey = obj.optString("topicKey"),
                clusterSize = obj.optInt("clusterSize", 1),
                clusterSources = obj.optInt("clusterSources", 1),
                clusterRank = obj.optInt("clusterRank", 0),
                relatedStories = relList
            )
        }
    }
}

class NewsEngine(context: Context) {

    private val filesDir: File = context.filesDir
    private val translationCacheFile = File(filesDir, "translations_v2.json")
    private val prefsFile = File(filesDir, "preferences.json")
    private val lastFeedFile = File(filesDir, "last_feed_v2.json")

    private val feedPool = Executors.newFixedThreadPool(12)
    private val translatePool = Executors.newFixedThreadPool(8)
    private val scheduler: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor()

    private val dataLock = Any()
    private var newsArticles: List<NewsArticle> = emptyList()
    private var communityArticles: List<NewsArticle> = emptyList()
    private var updatedAt: Long = 0L
    @Volatile private var refreshing: Boolean = false
    @Volatile private var translating: Boolean = false
    @Volatile private var currentRefreshLatch: CountDownLatch? = null
    private val initialLatch = CountDownLatch(1)

    private val translationCache = ConcurrentHashMap<String, String>()
    private val summaryCache = ConcurrentHashMap<String, String>()
    @Volatile private var translationDirty = false

    private val prefsLock = Any()
    private val reactions = mutableMapOf<String, String>()
    private val keywordWeights = mutableMapOf<String, Double>()
    private val categoryWeights = mutableMapOf<String, Double>()
    private val sourceWeights = mutableMapOf<String, Double>()
    private val dislikedTopics = mutableMapOf<String, Long>()
    private val disabledSources = mutableSetOf<String>()
    private var prefsUpdatedAt: Long = 0L

    init {
        loadTranslationCache()
        loadPreferences()
        loadLastFeedCache()
    }

    fun start() {
        scheduler.submit {
            try {
                refresh()
            } finally {
                initialLatch.countDown()
            }
        }
        scheduler.scheduleWithFixedDelay({
            try {
                refresh()
            } catch (_: Throwable) {
            }
        }, 75, 75, TimeUnit.SECONDS)
    }

    fun shutdown() {
        scheduler.shutdownNow()
        feedPool.shutdownNow()
        translatePool.shutdownNow()
    }

    fun refresh(waitIfInFlight: Boolean = true) {
        val existingLatch: CountDownLatch?
        val myLatch: CountDownLatch?
        synchronized(dataLock) {
            if (refreshing) {
                existingLatch = currentRefreshLatch
                myLatch = null
            } else {
                refreshing = true
                myLatch = CountDownLatch(1)
                currentRefreshLatch = myLatch
                existingLatch = null
            }
        }

        if (existingLatch != null) {
            if (waitIfInFlight) {
                try {
                    existingLatch.await(16, TimeUnit.SECONDS)
                } catch (_: InterruptedException) {
                }
            }
            return
        }

        try {
            // Phase 1: Fast parallel live web fetch across all 31 news RSS + 9 community sources (~2-4s)
            val newsFutures = NEWS_FEEDS.map { spec ->
                feedPool.submit(Callable { fetchRssFeed(spec, "news") })
            }
            val commFutures = listOf(
                feedPool.submit(Callable { fetchRssFeed(GEEKNEWS_FEED, "community") }),
                feedPool.submit(Callable { fetchArcaLive(18) }),
                feedPool.submit(Callable { fetchDogdrip(12) }),
                feedPool.submit(Callable { fetchClien(10) }),
                feedPool.submit(Callable { fetchHackerNews(14) }),
                feedPool.submit(Callable { fetchRedditSub("worldnews", 8) }),
                feedPool.submit(Callable { fetchRedditSub("technology", 8) }),
                feedPool.submit(Callable { fetchRedditSub("science", 6) }),
                feedPool.submit(Callable { fetchRedditSub("korea", 6) })
            )

            val rawNews = mutableListOf<NewsArticle>()
            for (f in newsFutures) {
                try {
                    rawNews.addAll(f.get(10, TimeUnit.SECONDS))
                } catch (_: Throwable) {
                }
            }

            val rawComm = mutableListOf<NewsArticle>()
            for (f in commFutures) {
                try {
                    rawComm.addAll(f.get(10, TimeUnit.SECONDS))
                } catch (_: Throwable) {
                }
            }

            val uniqueNews = dedupExact(rawNews).sortedByDescending { it.publishedAt }
            val krNews = uniqueNews.filter { it.lang == "ko" }.take(110)
            val enNews = uniqueNews.filter { it.lang == "en" }.take(65)

            val uniqueComm = dedupExact(rawComm)
            val krComm = uniqueComm.filter { it.lang == "ko" }.take(55)
            val enComm = uniqueComm.filter { it.lang == "en" }.take(35)

            // Apply already-cached translations immediately (0ms network wait)
            applyCachedTranslationsOnly(enNews + enComm)

            val phase1News = clusterByTopic((krNews + enNews).map { item ->
                item.keywords = extractKeywords(item.title, item.summary)
                item
            })
            val phase1Comm = clusterByTopic((krComm + enComm).map { item ->
                item.keywords = extractKeywords(item.title, item.summary)
                item
            })

            synchronized(dataLock) {
                if (phase1News.isNotEmpty()) newsArticles = phase1News
                if (phase1Comm.isNotEmpty()) communityArticles = phase1Comm
                updatedAt = System.currentTimeMillis() / 1000L
            }
            if (phase1News.isNotEmpty() || phase1Comm.isNotEmpty()) {
                saveLastFeedCache(newsArticles, communityArticles)
            }

            // Release waiters immediately after Phase 1 so user gets fresh news in ~2-4s!
            synchronized(dataLock) {
                refreshing = false
            }
            myLatch?.countDown()

            // Phase 2: Translate remaining uncached EN articles asynchronously without blocking UI
            val needsTr = (enNews + enComm).any { !it.translated }
            if (needsTr && !translating) {
                translatePool.submit {
                    translating = true
                    try {
                        val enNewsCopy = enNews.map { it.copy() }
                        val enCommCopy = enComm.map { it.copy() }
                        translateBatchArticles(enNewsCopy + enCommCopy)
                        saveTranslationCache()

                        val fullNews = clusterByTopic((krNews.map { it.copy() } + enNewsCopy).map { item ->
                            item.keywords = extractKeywords(item.title, item.summary)
                            item
                        })
                        val fullComm = clusterByTopic((krComm.map { it.copy() } + enCommCopy).map { item ->
                            item.keywords = extractKeywords(item.title, item.summary)
                            item
                        })
                        synchronized(dataLock) {
                            if (fullNews.isNotEmpty()) newsArticles = fullNews
                            if (fullComm.isNotEmpty()) communityArticles = fullComm
                            updatedAt = System.currentTimeMillis() / 1000L
                        }
                        if (fullNews.isNotEmpty() || fullComm.isNotEmpty()) {
                            saveLastFeedCache(newsArticles, communityArticles)
                        }
                    } catch (_: Throwable) {
                    } finally {
                        translating = false
                    }
                }
            }
        } finally {
            synchronized(dataLock) {
                refreshing = false
                if (currentRefreshLatch === myLatch) currentRefreshLatch = null
            }
            myLatch?.countDown()
        }
    }

    private fun applyCachedTranslationsOnly(items: List<NewsArticle>) {
        for (it in items) {
            if (it.lang != "en") continue
            val tKey = sha1Hex(it.originalTitle).take(16)
            val trT = translationCache[tKey]
            var ok = false
            if (trT != null) {
                it.title = trT
                ok = true
            }
            if (it.originalSummary.isNotBlank() && !HAS_KO_RE.containsMatchIn(it.originalSummary)) {
                val sKey = sha1Hex(it.originalSummary).take(16)
                val trS = translationCache[sKey]
                if (trS != null) {
                    it.summary = trS
                    ok = true
                }
            }
            if (ok) it.translated = true
        }
    }

    private fun dedupExact(raw: List<NewsArticle>): List<NewsArticle> {
        val priority = mapOf(
            "science" to 6, "tech" to 5, "politics" to 4, "economy" to 4,
            "global" to 3, "culture" to 3, "society" to 1
        )
        val byKey = LinkedHashMap<String, NewsArticle>()
        for (item in raw) {
            val normTitle = item.originalTitle.lowercase(Locale.ROOT)
                .replace(NON_WORD_RE, "").take(36)
            val linkKey = item.link.replace(Regex("""([?&])(utm_[^&]+|plink=[^&]+)&?"""), "$1").trimEnd('?', '&')
            val existing = byKey[linkKey] ?: byKey[normTitle]
            if (existing != null) {
                val pNew = priority[item.category] ?: 0
                val pOld = priority[existing.category] ?: 0
                if (pNew > pOld) {
                    if (item.image.isEmpty() && existing.image.isNotEmpty()) item.image = existing.image
                    byKey[linkKey] = item
                    byKey[normTitle] = item
                } else if (existing.image.isEmpty() && item.image.isNotEmpty()) {
                    existing.image = item.image
                }
            } else {
                byKey[linkKey] = item
                byKey[normTitle] = item
            }
        }
        val uniqueMap = LinkedHashMap<String, NewsArticle>()
        for (item in byKey.values) uniqueMap[item.id] = item
        return uniqueMap.values.toList()
    }

    fun getSnapshotJson(
        mode: String = "major",
        category: String = "all",
        reduceDuplicates: Boolean = true,
        includeRaw: Boolean = false
    ): String {
        if (newsArticles.isEmpty() && communityArticles.isEmpty()) {
            try {
                initialLatch.await(15, TimeUnit.SECONDS)
            } catch (_: InterruptedException) {
            }
        }

        val newsCopy: List<NewsArticle>
        val commCopy: List<NewsArticle>
        val ts: Long
        val isRef: Boolean
        synchronized(dataLock) {
            newsCopy = newsArticles.map { it.copy() }
            commCopy = communityArticles.map { it.copy() }
            ts = updatedAt
            isRef = refreshing
        }

        val dislikedIds: Set<String>
        val dislikedTopicKeys: Set<String>
        synchronized(prefsLock) {
            dislikedIds = reactions.filterValues { it == "dislike" }.keys.toHashSet()
            dislikedTopicKeys = dislikedTopics.keys.toHashSet()
        }

        val basePool = (if (mode == "community") commCopy else newsCopy).filter { !dislikedIds.contains(it.id) }
        var pool = if (category == "all") basePool else basePool.filter { it.category == category }

        var collapsedCount = 0
        if (reduceDuplicates) {
            val ordered = pool.sortedWith(
                compareBy<NewsArticle> { it.clusterRank }.thenByDescending { it.publishedAt }
            )
            val seen = HashSet<String>()
            val deduped = mutableListOf<NewsArticle>()
            for (item in ordered) {
                val tk = item.topicKey.ifEmpty { item.id }
                if (seen.contains(tk)) {
                    collapsedCount++
                    continue
                }
                seen.add(tk)
                deduped.add(item)
            }
            pool = deduped
        }

        val nowSec = System.currentTimeMillis() / 1000.0
        for (item in pool) {
            val (iScore, react) = scoreArticle(item)
            item.interestScore = iScore
            item.reaction = react

            val ageHours = max(0.05, (nowSec - item.publishedAt) / 3600.0)
            val recencyDecay = 1.0 / (1.0 + ln(1.0 + ageHours))
            item.majorScore = round2(
                item.clusterSources * 3.2 +
                    (if (item.isBreaking) 1.5 else 0.0) +
                    item.sourceWeight * 1.4 +
                    (if (item.image.isNotEmpty()) 0.8 else 0.0) +
                    recencyDecay * 4.5 +
                    iScore * 1.1
            )
        }

        fun isDemoted(it: NewsArticle): Boolean =
            (it.topicKey.isNotEmpty() && dislikedTopicKeys.contains(it.topicKey)) || it.interestScore <= -2.0

        fun interleaveByLang(list: List<NewsArticle>, koPerEn: Int): List<NewsArticle> {
            val kr = list.filter { it.lang == "ko" }
            val en = list.filter { it.lang == "en" }
            val mixed = mutableListOf<NewsArticle>()
            var i = 0
            var j = 0
            while (i < kr.size || j < en.size) {
                var c = 0
                while (c < koPerEn && i < kr.size) {
                    mixed.add(kr[i++])
                    c++
                }
                if (j < en.size) mixed.add(en[j++])
            }
            return mixed
        }

        val normal = pool.filter { !isDemoted(it) }
        val demoted = pool.filter { isDemoted(it) }

        val finalList: List<NewsArticle> = when (mode) {
            "live" -> {
                normal.sortedByDescending { it.publishedAt } +
                    demoted.sortedWith(
                        compareByDescending<NewsArticle> { it.interestScore }
                            .thenByDescending { it.publishedAt }
                    )
            }
            "community" -> {
                val nSorted = normal.sortedByDescending { it.majorScore }
                val dSorted = demoted.sortedWith(
                    compareByDescending<NewsArticle> { it.interestScore }
                        .thenByDescending { it.majorScore }
                )
                if (category == "all") interleaveByLang(nSorted, 2) + interleaveByLang(dSorted, 2)
                else nSorted + dSorted
            }
            else -> {
                val nSorted = normal.sortedByDescending { it.majorScore }
                val dSorted = demoted.sortedWith(
                    compareByDescending<NewsArticle> { it.interestScore }
                        .thenByDescending { it.majorScore }
                )
                if (category == "all") interleaveByLang(nSorted, 1) + interleaveByLang(dSorted, 1)
                else nSorted + dSorted
            }
        }

        val out = JSONObject().apply {
            put("mode", mode)
            put("category", category)
            put("reduceDuplicates", reduceDuplicates)
            put("collapsedCount", collapsedCount)
            put("updatedAt", ts)
            put("refreshing", isRef)
            put("totalNews", newsCopy.size)
            put("totalCommunity", commCopy.size)
            val itemsArr = JSONArray()
            for (it in finalList) itemsArr.put(it.toJson())
            put("items", itemsArr)
            if (includeRaw) {
                val rawNewsArr = JSONArray()
                for (it in newsCopy) {
                    val (sc, rc) = scoreArticle(it)
                    it.interestScore = sc
                    it.reaction = rc
                    rawNewsArr.put(it.toJson())
                }
                val rawCommArr = JSONArray()
                for (it in commCopy) {
                    val (sc, rc) = scoreArticle(it)
                    it.interestScore = sc
                    it.reaction = rc
                    rawCommArr.put(it.toJson())
                }
                put("rawNews", rawNewsArr)
                put("rawCommunity", rawCommArr)
            }
        }
        return out.toString()
    }

    fun getPreferencesJson(): String = synchronized(prefsLock) { buildPrefsJsonObject().toString() }

    fun recordReaction(
        articleId: String,
        reaction: String,
        keywords: List<String>,
        category: String,
        source: String,
        topicKey: String
    ): String {
        synchronized(prefsLock) {
            val prev = reactions[articleId]
            if (prev == "like") applyDeltaLocked(keywords, category, source, topicKey, -1.0, false)
            else if (prev == "dislike") applyDeltaLocked(keywords, category, source, topicKey, +1.0, true)

            when (reaction) {
                "like" -> {
                    reactions[articleId] = "like"
                    applyDeltaLocked(keywords, category, source, topicKey, +1.0, false)
                }
                "dislike" -> {
                    reactions[articleId] = "dislike"
                    applyDeltaLocked(keywords, category, source, topicKey, -1.0, true)
                }
                else -> reactions.remove(articleId)
            }

            if (reactions.size > 700) {
                reactions.keys.take(reactions.size - 600).forEach { reactions.remove(it) }
            }
            prefsUpdatedAt = System.currentTimeMillis() / 1000L
            savePreferencesLocked()
            return JSONObject().apply {
                put("ok", true)
                put("preferences", buildPrefsJsonObject())
            }.toString()
        }
    }

    fun setKeyword(keyword: String, weight: Double): String {
        val kw = keyword.trim().trimStart('#')
        if (kw.isEmpty()) return getPreferencesJson()
        synchronized(prefsLock) {
            val v = round2(max(-15.0, min(15.0, weight)))
            if (abs(v) < 0.05) keywordWeights.remove(kw)
            else keywordWeights[kw] = v
            prefsUpdatedAt = System.currentTimeMillis() / 1000L
            savePreferencesLocked()
            return JSONObject().apply {
                put("ok", true)
                put("preferences", buildPrefsJsonObject())
            }.toString()
        }
    }

    fun toggleSource(source: String, disabled: Boolean): String {
        val src = source.trim()
        if (src.isEmpty()) return getPreferencesJson()
        synchronized(prefsLock) {
            if (disabled) disabledSources.add(src) else disabledSources.remove(src)
            prefsUpdatedAt = System.currentTimeMillis() / 1000L
            savePreferencesLocked()
            return JSONObject().apply {
                put("ok", true)
                put("preferences", buildPrefsJsonObject())
            }.toString()
        }
    }

    fun removeKeyword(keyword: String): String {
        synchronized(prefsLock) {
            keywordWeights.remove(keyword)
            prefsUpdatedAt = System.currentTimeMillis() / 1000L
            savePreferencesLocked()
            return JSONObject().apply {
                put("ok", true)
                put("preferences", buildPrefsJsonObject())
            }.toString()
        }
    }

    fun resetPreferences(): String {
        synchronized(prefsLock) {
            reactions.clear()
            keywordWeights.clear()
            categoryWeights.clear()
            sourceWeights.clear()
            dislikedTopics.clear()
            disabledSources.clear()
            prefsUpdatedAt = System.currentTimeMillis() / 1000L
            savePreferencesLocked()
            return JSONObject().apply {
                put("ok", true)
                put("preferences", buildPrefsJsonObject())
            }.toString()
        }
    }

    private fun applyDeltaLocked(
        keywords: List<String>,
        category: String,
        source: String,
        topicKey: String,
        sign: Double,
        wasDislike: Boolean
    ) {
        val kwStep = if (wasDislike) 2.5 else 2.0
        val catStep = if (wasDislike) 0.7 else 0.8
        val srcStep = if (wasDislike) 0.6 else 0.5

        for (kw in keywords.take(6)) {
            if (kw.isBlank()) continue
            val v = round2((keywordWeights[kw] ?: 0.0) + sign * kwStep)
            if (abs(v) < 0.05) keywordWeights.remove(kw)
            else keywordWeights[kw] = max(-15.0, min(15.0, v))
        }
        if (category.isNotBlank()) {
            val v = round2((categoryWeights[category] ?: 0.0) + sign * catStep)
            if (abs(v) < 0.05) categoryWeights.remove(category)
            else categoryWeights[category] = max(-10.0, min(10.0, v))
        }
        if (source.isNotBlank()) {
            val v = round2((sourceWeights[source] ?: 0.0) + sign * srcStep)
            if (abs(v) < 0.05) sourceWeights.remove(source)
            else sourceWeights[source] = max(-10.0, min(10.0, v))
        }
        if (topicKey.isNotBlank()) {
            if (sign < 0 && wasDislike) dislikedTopics[topicKey] = System.currentTimeMillis() / 1000L
            else if (sign > 0 && wasDislike) dislikedTopics.remove(topicKey)
        }
    }

    private fun scoreArticle(item: NewsArticle): Pair<Double, String?> {
        synchronized(prefsLock) {
            var score = 0.0
            for (kw in item.keywords) score += keywordWeights[kw] ?: 0.0
            score += categoryWeights[item.category] ?: 0.0
            score += sourceWeights[item.source] ?: 0.0
            if (item.topicKey.isNotEmpty() && dislikedTopics.containsKey(item.topicKey)) score -= 6.0
            val react = reactions[item.id]
            if (react == "dislike") score -= 10.0
            return Pair(round2(score), react)
        }
    }

    private fun buildPrefsJsonObject(): JSONObject = JSONObject().apply {
        put("reactions", JSONObject(reactions as Map<*, *>))
        put("keywords", JSONObject(keywordWeights as Map<*, *>))
        put("categories", JSONObject(categoryWeights as Map<*, *>))
        put("sources", JSONObject(sourceWeights as Map<*, *>))
        put("dislikedTopics", JSONObject(dislikedTopics as Map<*, *>))
        put("disabledSources", JSONArray(disabledSources.toList()))
        put("updatedAt", prefsUpdatedAt)
    }

    // --- On-Device Free Extractive 3-Bullet Article Summarizer ---
    fun summarizeArticleJson(url: String, title: String, lang: String): String {
        val cleanUrl = url.trim()
        if (!cleanUrl.startsWith("http://") && !cleanUrl.startsWith("https://")) {
            return """{"ok":false,"bullets":[],"lead":""}"""
        }
        summaryCache[cleanUrl]?.let { return it }

        val body = httpGet(cleanUrl, 7000) ?: return """{"ok":false,"bullets":[],"lead":""}"""

        var metaDesc = ""
        val metaRegexes = listOf(
            Regex("""<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']""", RegexOption.IGNORE_CASE),
            Regex("""<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:description["']""", RegexOption.IGNORE_CASE),
            Regex("""<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']""", RegexOption.IGNORE_CASE),
            Regex("""<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']""", RegexOption.IGNORE_CASE)
        )
        for (re in metaRegexes) {
            val m = re.find(body)
            if (m != null) {
                val cand = cleanHtml(m.groupValues[1], 280)
                if (cand.length >= 24) {
                    metaDesc = cand
                    break
                }
            }
        }

        val stripNoise = Regex(
            """<(script|style|noscript|nav|header|footer|aside|form|iframe|svg)[^>]*>.*?</\1>""",
            setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE)
        )
        val cleaned = stripNoise.replace(body, " ")
        val articleMatch = Regex("""<article[^>]*>(.*?)</article>""", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE)).find(cleaned)
        val region = if (articleMatch != null && articleMatch.groupValues[1].length > 200) articleMatch.groupValues[1] else cleaned

        val rawParas = mutableListOf<String>()
        val pRegex = Regex("""<p[^>]*>(.*?)</p>""", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE))
        pRegex.findAll(region).take(45).forEach { rawParas.add(it.groupValues[1]) }
        if (rawParas.size < 2) {
            val divRegex = Regex(
                """<div[^>]+class="[^"]*(?:article|content|post_content|view_content|fr-view|document)[^"]*"[^>]*>(.*?)</div>""",
                setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE)
            )
            divRegex.findAll(cleaned).take(15).forEach { rawParas.add(it.groupValues[1]) }
        }

        val skipRe = Regex(
            """(무단\s*전재|재배포\s*금지|저작권|구독하기|로그인|회원가입|댓글\s*\d+|광고|Copyright|All rights reserved|Subscribe|Sign up|Cookie|JavaScript|기자\s*=|뉴스레터)""",
            RegexOption.IGNORE_CASE
        )
        val splitRe = Regex("""(?<=[.!?다요])\s+""")
        val numRe = Regex("""\d+(?:%|억|만|조|원|달러|명|건|년|월|일|\.\d+)""")
        val sentences = mutableListOf<String>()
        val seenNorm = HashSet<String>()

        for (p in rawParas) {
            val txt = cleanHtml(p, 600)
            if (txt.length < 22 || skipRe.containsMatchIn(txt)) continue
            for (rawS in splitRe.split(txt)) {
                val s = rawS.trim()
                if (s.length < 22 || s.length > 220 || skipRe.containsMatchIn(s)) continue
                val norm = NON_WORD_RE.replace(s.lowercase(Locale.ROOT), "").take(40)
                if (!seenNorm.add(norm)) continue
                sentences.add(s)
                if (sentences.size >= 24) break
            }
            if (sentences.size >= 24) break
        }

        if (sentences.isEmpty() && metaDesc.isNotEmpty()) {
            sentences.add(metaDesc)
        }
        if (sentences.isEmpty()) {
            return """{"ok":false,"bullets":[],"lead":""}"""
        }

        val titleKws = extractKeywords(title, "").toSet()
        data class ScoredSentence(val score: Double, val idx: Int, val text: String)
        val scored = sentences.mapIndexed { idx, s ->
            val sKws = extractKeywords(s, "").toSet()
            val overlap = titleKws.intersect(sKws).size
            val posBonus = when {
                idx == 0 -> 2.4
                idx == 1 -> 1.5
                idx <= 4 -> 0.7
                else -> 0.0
            }
            val numBonus = if (numRe.containsMatchIn(s)) 0.8 else 0.0
            val quoteBonus = if (s.contains('"') || s.contains('“') || s.contains('\'')) 0.5 else 0.0
            val lenBonus = if (s.length in 40..155) 0.6 else 0.0
            ScoredSentence(overlap * 1.9 + posBonus + numBonus + quoteBonus + lenBonus, idx, s)
        }

        var bullets = scored.sortedByDescending { it.score }.take(3).sortedBy { it.idx }.map { it.text }
        var translated = false
        val needsTr = lang == "en" || bullets.none { HAS_KO_RE.containsMatchIn(it) }
        if (needsTr && bullets.isNotEmpty()) {
            val joined = bullets.joinToString("\n@@@@@\n")
            val (trJoined, okBatch) = translateEnToKo(joined)
            val batchParts = if (okBatch) Regex("""\s*@{4,6}\s*""").split(trJoined).map { it.trim() } else emptyList()
            if (batchParts.size == bullets.size && batchParts.all { it.isNotEmpty() }) {
                bullets = batchParts
                translated = true
            } else {
                val newList = mutableListOf<String>()
                for (b in bullets) {
                    val (tr, ok) = translateEnToKo(b)
                    newList.add(tr)
                    if (ok) translated = true
                }
                bullets = newList
            }
            if (translated) saveTranslationCache()
        }

        val outJson = JSONObject().apply {
            put("ok", true)
            put("bullets", JSONArray(bullets))
            put("lead", bullets.firstOrNull() ?: metaDesc)
            put("translated", translated)
        }.toString()

        if (summaryCache.size > 300) summaryCache.clear()
        summaryCache[cleanUrl] = outJson
        return outJson
    }

    // --- RSS / Atom Fetcher ---
    private fun fetchRssFeed(spec: FeedSpec, itemType: String): List<NewsArticle> {
        val result = mutableListOf<NewsArticle>()
        val xmlBody = httpGet(spec.url, 8000) ?: return result
        try {
            val parser = Xml.newPullParser()
            parser.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, false)
            parser.setInput(StringReader(xmlBody))

            var eventType = parser.eventType
            var insideItem = false
            var title = ""
            var link = ""
            var desc = ""
            var pubDate = ""
            val imgCandidates = mutableListOf<Pair<Int, String>>()
            val nowSec = System.currentTimeMillis() / 1000L

            while (eventType != XmlPullParser.END_DOCUMENT) {
                when (eventType) {
                    XmlPullParser.START_TAG -> {
                        val tag = parser.name.lowercase(Locale.ROOT)
                        if (tag == "item" || tag == "entry") {
                            insideItem = true
                            title = ""
                            link = ""
                            desc = ""
                            pubDate = ""
                            imgCandidates.clear()
                        } else if (insideItem) {
                            when {
                                tag == "title" -> title = safeNextText(parser)
                                tag == "link" -> {
                                    val href = parser.getAttributeValue(null, "href")
                                    val txt = safeNextText(parser)
                                    if (link.isEmpty()) link = (href ?: txt).trim()
                                }
                                tag == "description" || tag == "summary" || tag == "content" || tag == "content:encoded" -> {
                                    val txt = safeNextText(parser)
                                    if (txt.length > desc.length + 40 || desc.isEmpty()) desc = txt
                                }
                                tag == "pubdate" || tag == "published" || tag == "updated" || tag == "dc:date" -> {
                                    if (pubDate.isEmpty()) pubDate = safeNextText(parser)
                                }
                                tag.contains("thumbnail") || tag.contains("content") || tag == "enclosure" -> {
                                    val urlAttr = parser.getAttributeValue(null, "url")
                                        ?: parser.getAttributeValue(null, "href") ?: ""
                                    if (urlAttr.startsWith("http")) {
                                        val mime = (parser.getAttributeValue(null, "type") ?: "").lowercase(Locale.ROOT)
                                        val medium = (parser.getAttributeValue(null, "medium") ?: "").lowercase(Locale.ROOT)
                                        val isImage = mime.startsWith("image/") ||
                                            medium == "image" ||
                                            (mime.isEmpty() && (tag.contains("thumbnail") || IMAGE_EXT_RE.containsMatchIn(urlAttr)))
                                        if (isImage) {
                                            val w = parser.getAttributeValue(null, "width")?.toIntOrNull()
                                                ?: if (tag == "enclosure") 500 else 300
                                            imgCandidates.add(Pair(w, urlAttr))
                                        }
                                    }
                                }
                            }
                        }
                    }
                    XmlPullParser.END_TAG -> {
                        val tag = parser.name.lowercase(Locale.ROOT)
                        if ((tag == "item" || tag == "entry") && insideItem) {
                            insideItem = false
                            val cleanTitle = cleanHtml(title, 160)
                            var cleanSum = cleanHtml(desc, 300)
                            if (cleanSum == cleanTitle) cleanSum = ""

                            if (cleanTitle.isNotEmpty() && link.isNotEmpty()) {
                                var pubSec = parsePubDate(pubDate, nowSec - 3600)
                                if (pubSec > nowSec + 300) pubSec = nowSec

                                var bestImg = imgCandidates.maxByOrNull { it.first }?.second ?: ""
                                if (bestImg.isEmpty()) {
                                    bestImg = IMG_SRC_RE.find(desc)?.groupValues?.getOrNull(1) ?: ""
                                }
                                if (bestImg.contains("ichef.bbci.co.uk/ace/standard/240/")) {
                                    bestImg = bestImg.replace("/ace/standard/240/", "/ace/standard/800/")
                                }

                                val ageSec = max(0L, nowSec - pubSec)
                                val isBreaking = itemType == "news" &&
                                    (ageSec <= 1800L || (ageSec <= 10800L && BREAKING_RE.containsMatchIn(cleanTitle)))
                                val id = sha1Hex("$link|$cleanTitle").take(12)

                                result.add(
                                    NewsArticle(
                                        id = id,
                                        itemType = itemType,
                                        title = cleanTitle,
                                        summary = cleanSum,
                                        originalTitle = cleanTitle,
                                        originalSummary = cleanSum,
                                        link = link,
                                        image = bestImg,
                                        source = spec.source,
                                        sourceWeight = spec.weight,
                                        feedId = spec.id,
                                        lang = spec.lang,
                                        region = spec.region,
                                        category = spec.category,
                                        categoryLabel = CATEGORY_LABELS[spec.category] ?: spec.category,
                                        accent = spec.accent,
                                        publishedAt = pubSec,
                                        isBreaking = isBreaking,
                                        communityMeta = if (itemType == "community") "테크·개발 이슈" else ""
                                    )
                                )
                                if (result.size >= spec.limit) break
                            }
                        }
                    }
                }
                eventType = parser.next()
            }
        } catch (_: Throwable) {
        }
        return result
    }

    // --- Community Fetchers ---
    private fun fetchArcaLive(limit: Int): List<NewsArticle> {
        val result = mutableListOf<NewsArticle>()
        val body = httpGet("https://arca.live/b/live", 7000) ?: return result
        val blocks = body.split("""<div class="vrow hybrid""").drop(1)
        val nowSec = System.currentTimeMillis() / 1000L
        val seen = HashSet<String>()

        val titleRe1 = Regex(
            """<a[^>]*class="[^"]*hybrid-title[^"]*"[^>]*href="(/b/live/(\d+)[^"]*)"[^>]*>(.*?)</a>""",
            setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE)
        )
        val titleRe2 = Regex(
            """<a[^>]*href="(/b/live/(\d+)[^"]*)"[^>]*class="[^"]*title[^"]*"[^>]*>(.*?)</a>""",
            setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE)
        )
        val badgeSpanRe = Regex(
            """<span[^>]*class="[^"]*(?:badge|info|comment-count)[^"]*"[^>]*>.*?</span>""",
            setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE)
        )
        val chanRe = Regex("""<a[^>]*class="[^"]*badge[^"]*"[^>]*>(.*?)</a>""", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE))
        val commentRe = Regex("""class="comment-count"[^>]*>\[?(\d+)]?""", RegexOption.IGNORE_CASE)
        val timeRe = Regex("""<time[^>]*datetime="([^"]+)"""", RegexOption.IGNORE_CASE)
        val imgRe = Regex("""<img[^>]+src="([^"]+)"""", RegexOption.IGNORE_CASE)

        for (b in blocks) {
            val head = b.take(200)
            if (head.contains("notice") || head.contains("col-ad")) continue
            val m = titleRe1.find(b) ?: titleRe2.find(b) ?: continue
            val href = m.groupValues[1]
            val postId = m.groupValues[2]
            if (seen.contains(postId)) continue

            val cleanedInner = badgeSpanRe.replace(m.groupValues[3], "")
            val title = TRAILING_COMMENT_RE.replace(cleanHtml(cleanedInner, 140), "").trim()
            if (title.length < 3 || title.contains("광고") || title.contains("공지")) continue

            val channel = chanRe.find(b)?.groupValues?.getOrNull(1)?.let { cleanHtml(it, 30) }?.ifEmpty { "베스트" } ?: "베스트"
            val cCount = commentRe.find(b)?.groupValues?.getOrNull(1)
            val meta = if (cCount != null) "$channel · 댓글 $cCount" else "$channel 채널"

            val dtStr = timeRe.find(b)?.groupValues?.getOrNull(1) ?: ""
            var pubSec = parsePubDate(dtStr, nowSec - result.size * 300L)
            if (pubSec > nowSec + 300) pubSec = nowSec

            var img = imgRe.find(b)?.groupValues?.getOrNull(1)?.replace("&amp;", "&") ?: ""
            if (img.startsWith("//")) img = "https:$img"
            if (!img.startsWith("http")) img = ""

            seen.add(postId)
            val fullLink = "https://arca.live${href.substringBefore("?")}"
            result.add(
                NewsArticle(
                    id = sha1Hex("$fullLink|$title").take(12),
                    itemType = "community",
                    title = title,
                    summary = "아카라이브 실시간 베스트($channel 채널)에서 주목받고 있는 화제 글입니다.",
                    originalTitle = title,
                    originalSummary = "",
                    link = fullLink,
                    image = img,
                    source = "아카라이브 베스트",
                    sourceWeight = 1.15,
                    feedId = "arca_live",
                    lang = "ko",
                    region = "kr",
                    category = "arca",
                    categoryLabel = "아카라이브",
                    accent = "#16A34A",
                    publishedAt = pubSec,
                    isBreaking = false,
                    communityMeta = meta
                )
            )
            if (result.size >= limit) break
        }
        return result
    }

    private fun fetchDogdrip(limit: Int): List<NewsArticle> {
        val result = mutableListOf<NewsArticle>()
        val body = httpGet("https://www.dogdrip.net/dogdrip", 7000) ?: return result
        val nowSec = System.currentTimeMillis() / 1000L
        val seen = HashSet<String>()
        val regex = Regex("""<a[^>]+href="(https://www\.dogdrip\.net/(\d+))"[^>]+class="[^"]*title-link[^"]*"[^>]*>(.*?)</a>""", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE))
        for (m in regex.findAll(body)) {
            val url = m.groupValues[1]
            val postId = m.groupValues[2]
            val inner = m.groupValues[3]
            if (seen.contains(postId)) continue
            val title = cleanHtml(inner, 140)
            if (title.length < 4 || title.contains("공지") || title.contains("이용 규칙")) continue
            seen.add(postId)
            result.add(
                NewsArticle(
                    id = sha1Hex("$url|$title").take(12),
                    itemType = "community",
                    title = title,
                    summary = "개드립 인기 게시판에서 주목받고 있는 실시간 커뮤니티 이슈입니다.",
                    originalTitle = title,
                    originalSummary = "",
                    link = url,
                    image = "",
                    source = "개드립",
                    sourceWeight = 1.05,
                    feedId = "dogdrip",
                    lang = "ko",
                    region = "kr",
                    category = "kr_comm",
                    categoryLabel = "국내커뮤",
                    accent = "#2563EB",
                    publishedAt = nowSec - result.size * 210L,
                    isBreaking = false,
                    communityMeta = "인기글"
                )
            )
            if (result.size >= limit) break
        }
        return result
    }

    private fun fetchClien(limit: Int): List<NewsArticle> {
        val result = mutableListOf<NewsArticle>()
        val body = httpGet("https://www.clien.net/service/board/park", 7000) ?: return result
        val nowSec = System.currentTimeMillis() / 1000L
        val seen = HashSet<String>()
        val regex = Regex("""<a[^>]+href="(/service/board/park/(\d+)[^"]*)"[^>]*>(.*?)</a>""", RegexOption.DOT_MATCHES_ALL)
        for (m in regex.findAll(body)) {
            val href = m.groupValues[1]
            val postId = m.groupValues[2]
            val inner = m.groupValues[3]
            if (seen.contains(postId)) continue
            val raw = cleanHtml(inner, 160)
            if (raw.length < 10 || raw.contains("공지") || raw.contains("이용규칙")) continue
            var title = CLIEN_TIME_SUFFIX_RE.replace(raw, "").trim()
            title = CLIEN_YMD_SUFFIX_RE.replace(title, "").trim()
            title = CLIEN_DATE_SUFFIX_RE.replace(title, "").trim()
            title = LEADING_DIGITS_RE.replace(title, "").trim()
            title = TRAILING_DIGITS_RE.replace(title, "").trim()
            if (title.length < 5) continue
            seen.add(postId)
            val fullLink = "https://www.clien.net${href.substringBefore("?")}"
            result.add(
                NewsArticle(
                    id = sha1Hex("$fullLink|$title").take(12),
                    itemType = "community",
                    title = title,
                    summary = "클리앙 모두의공원에서 올라온 최신 화제 글입니다.",
                    originalTitle = title,
                    originalSummary = "",
                    link = fullLink,
                    image = "",
                    source = "클리앙",
                    sourceWeight = 1.0,
                    feedId = "clien_park",
                    lang = "ko",
                    region = "kr",
                    category = "kr_comm",
                    categoryLabel = "국내커뮤",
                    accent = "#475569",
                    publishedAt = nowSec - result.size * 200L,
                    isBreaking = false,
                    communityMeta = "모두의공원"
                )
            )
            if (result.size >= limit) break
        }
        return result
    }

    private fun fetchHackerNews(limit: Int): List<NewsArticle> {
        val result = mutableListOf<NewsArticle>()
        val rawIds = httpGet("https://hacker-news.firebaseio.com/v0/topstories.json", 6000) ?: return result
        val ids = try {
            val arr = JSONArray(rawIds)
            (0 until min(limit, arr.length())).map { arr.optLong(it) }
        } catch (_: Throwable) {
            return result
        }
        for (sid in ids) {
            val raw = httpGet("https://hacker-news.firebaseio.com/v0/item/$sid.json", 5000) ?: continue
            try {
                val d = JSONObject(raw)
                val title = d.optString("title").trim()
                if (title.isEmpty()) continue
                val hnUrl = "https://news.ycombinator.com/item?id=$sid"
                val extUrl = d.optString("url", hnUrl)
                val score = d.optInt("score", 0)
                val comments = d.optInt("descendants", 0)
                val host = runCatching { URL(extUrl).host.removePrefix("www.") }.getOrDefault("")
                val summary = "Hacker News 인기 이슈 · 추천 $score · 댓글 $comments" + if (host.isNotEmpty()) " · $host" else ""
                result.add(
                    NewsArticle(
                        id = sha1Hex("$hnUrl|$title").take(12),
                        itemType = "community",
                        title = title,
                        summary = summary,
                        originalTitle = title,
                        originalSummary = summary,
                        link = hnUrl,
                        image = "",
                        source = "Hacker News",
                        sourceWeight = 1.25,
                        feedId = "hacker_news",
                        lang = "en",
                        region = "global",
                        category = "tech_comm",
                        categoryLabel = "테크커뮤",
                        accent = "#EA580C",
                        publishedAt = d.optLong("time", System.currentTimeMillis() / 1000L),
                        isBreaking = false,
                        communityMeta = "▲ $score · 댓글 $comments"
                    )
                )
            } catch (_: Throwable) {
            }
        }
        return result
    }

    private fun fetchRedditSub(sub: String, limit: Int): List<NewsArticle> {
        val result = mutableListOf<NewsArticle>()
        val raw = httpGet(
            "https://www.reddit.com/r/$sub/hot.json?limit=$limit",
            6500,
            "android:com.newsshorts.app:v1.1.0 (by /u/newsshorts)"
        ) ?: return result
        try {
            val children = JSONObject(raw).optJSONObject("data")?.optJSONArray("children") ?: return result
            for (i in 0 until children.length()) {
                val d = children.optJSONObject(i)?.optJSONObject("data") ?: continue
                if (d.optBoolean("stickied") || d.optBoolean("over_18")) continue
                val title = cleanHtml(d.optString("title"), 160)
                if (title.isEmpty()) continue
                val link = "https://www.reddit.com${d.optString("permalink")}"
                val score = d.optInt("score", 0)
                val comments = d.optInt("num_comments", 0)
                val selfText = cleanHtml(d.optString("selftext"), 190)
                val summary = selfText.ifEmpty { "Reddit r/$sub 인기 토픽 · 추천 $score · 댓글 $comments" }
                var img = ""
                val imgs = d.optJSONObject("preview")?.optJSONArray("images")
                if (imgs != null && imgs.length() > 0) {
                    val rawUrl = imgs.optJSONObject(0)?.optJSONObject("source")?.optString("url") ?: ""
                    img = rawUrl.replace("&amp;", "&")
                }
                result.add(
                    NewsArticle(
                        id = sha1Hex("$link|$title").take(12),
                        itemType = "community",
                        title = title,
                        summary = summary,
                        originalTitle = title,
                        originalSummary = summary,
                        link = link,
                        image = if (img.startsWith("http")) img else "",
                        source = "Reddit r/$sub",
                        sourceWeight = 1.2,
                        feedId = "reddit_$sub",
                        lang = "en",
                        region = "global",
                        category = "reddit",
                        categoryLabel = "레딧",
                        accent = "#FF4500",
                        publishedAt = d.optLong("created_utc", System.currentTimeMillis() / 1000L),
                        isBreaking = false,
                        communityMeta = "▲ $score · 댓글 $comments"
                    )
                )
            }
        } catch (_: Throwable) {
        }
        return result
    }

    private fun safeNextText(parser: XmlPullParser): String =
        runCatching { parser.nextText() ?: "" }.getOrDefault("")

    private fun translateArticle(item: NewsArticle): NewsArticle {
        if (item.lang != "en") return item
        if (item.originalSummary.isNotEmpty() && HAS_KO_RE.containsMatchIn(item.originalSummary)) {
            val (trTitle, ok) = translateEnToKo(item.originalTitle)
            item.title = trTitle
            item.translated = ok
            return item
        }
        if (item.originalSummary.isNotEmpty()) {
            val combined = "${item.originalTitle}\n|||\n${item.originalSummary}"
            val (tr, ok) = translateEnToKo(combined)
            if (ok && tr.contains("|||")) {
                val parts = tr.split("|||", limit = 2)
                item.title = parts[0].trim().ifEmpty { item.originalTitle }
                item.summary = parts.getOrNull(1)?.trim() ?: item.originalSummary
                item.translated = true
                return item
            }
        }
        val (trTitle, ok1) = translateEnToKo(item.originalTitle)
        val (trSum, ok2) = if (item.originalSummary.isNotEmpty()) translateEnToKo(item.originalSummary) else Pair("", false)
        item.title = trTitle
        item.summary = trSum
        item.translated = ok1 || ok2
        return item
    }

    private fun translateBatchArticles(items: List<NewsArticle>) {
        val texts = LinkedHashSet<String>()
        for (it in items) {
            if (it.lang != "en") continue
            if (it.originalTitle.isNotBlank()) texts.add(it.originalTitle)
            if (it.originalSummary.isNotBlank() && !HAS_KO_RE.containsMatchIn(it.originalSummary)) {
                texts.add(it.originalSummary)
            }
        }
        val missing = mutableListOf<String>()
        val results = HashMap<String, Pair<String, Boolean>>()
        for (t in texts) {
            val key = sha1Hex(t).take(16)
            val cached = translationCache[key]
            if (cached != null) results[t] = Pair(cached, true)
            else {
                results[t] = Pair(t, false)
                missing.add(t)
            }
        }

        var idx = 0
        val splitRe = Regex("""\s*@{4,6}\s*""")
        while (idx < missing.size) {
            val chunk = mutableListOf<String>()
            var totalLen = 0
            while (idx < missing.size && chunk.size < 6 && totalLen + missing[idx].length < 1350) {
                chunk.add(missing[idx])
                totalLen += missing[idx].length + 12
                idx++
            }
            if (chunk.isEmpty()) {
                chunk.add(missing[idx])
                idx++
            }
            val joined = chunk.joinToString("\n@@@@@\n")
            val (trJoined, ok) = translateEnToKo(joined)
            if (ok) {
                val parts = splitRe.split(trJoined).map { it.trim() }
                if (parts.size == chunk.size) {
                    for (i in chunk.indices) {
                        val orig = chunk[i]
                        val tr = parts[i]
                        if (tr.isNotEmpty()) {
                            translationCache[sha1Hex(orig).take(16)] = tr
                            translationDirty = true
                            results[orig] = Pair(tr, true)
                        }
                    }
                    runCatching { Thread.sleep(180) }
                    continue
                }
            }
            for (orig in chunk) {
                results[orig] = translateEnToKo(orig)
                runCatching { Thread.sleep(150) }
            }
        }

        for (it in items) {
            if (it.lang != "en") continue
            val (trT, ok1) = results[it.originalTitle] ?: Pair(it.originalTitle, false)
            it.title = trT
            var ok2 = false
            if (it.originalSummary.isNotBlank() && !HAS_KO_RE.containsMatchIn(it.originalSummary)) {
                val (trS, o2) = results[it.originalSummary] ?: Pair(it.originalSummary, false)
                it.summary = trS
                ok2 = o2
            }
            it.translated = ok1 || ok2
        }
    }

    private fun translateEnToKo(text: String): Pair<String, Boolean> {
        if (text.isBlank()) return Pair("", false)
        val key = sha1Hex(text).take(16)
        translationCache[key]?.let { return Pair(it, true) }

        return try {
            val encoded = URLEncoder.encode(text, "UTF-8")
            val url = "https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ko&dt=t&q=$encoded"
            val body = httpGet(url, 5500) ?: return Pair(text, false)
            val root = JSONArray(body)
            val segments = root.optJSONArray(0) ?: return Pair(text, false)
            val sb = StringBuilder()
            for (i in 0 until segments.length()) {
                val seg = segments.optJSONArray(i) ?: continue
                val piece = seg.optString(0, "")
                if (piece.isNotEmpty() && piece != "null") sb.append(piece)
            }
            val translated = sb.toString().trim()
            if (translated.isNotEmpty()) {
                translationCache[key] = translated
                translationDirty = true
                Pair(translated, true)
            } else Pair(text, false)
        } catch (_: Throwable) {
            Pair(text, false)
        }
    }

    private fun clusterByTopic(items: List<NewsArticle>): List<NewsArticle> {
        data class Cluster(val keywords: MutableSet<String>, val members: MutableList<NewsArticle>)
        val clusters = mutableListOf<Cluster>()

        for (item in items) {
            val kws = item.keywords.toSet()
            var bestCluster: Cluster? = null
            var bestSim = 0.0

            if (kws.isNotEmpty()) {
                for (cl in clusters) {
                    val shared = kws.intersect(cl.keywords)
                    if (shared.isEmpty()) continue
                    val unionSize = kws.union(cl.keywords).size.coerceAtLeast(1)
                    val jaccard = shared.size.toDouble() / unionSize
                    val overlapMin = shared.size.toDouble() / min(kws.size, cl.keywords.size).coerceAtLeast(1)
                    if ((shared.size >= 2 && (jaccard >= 0.28 || overlapMin >= 0.45)) || jaccard >= 0.45) {
                        val score = jaccard + overlapMin * 0.5
                        if (score > bestSim) {
                            bestSim = score
                            bestCluster = cl
                        }
                    }
                }
            }

            if (bestCluster != null) {
                bestCluster.members.add(item)
                bestCluster.keywords.addAll(kws.take(4))
            } else {
                clusters.add(Cluster(kws.toMutableSet(), mutableListOf(item)))
            }
        }

        val annotated = mutableListOf<NewsArticle>()
        for (cl in clusters) {
            cl.members.sortWith(
                compareByDescending<NewsArticle> { if (it.image.isNotEmpty()) 1 else 0 }
                    .thenByDescending { it.sourceWeight }
                    .thenByDescending { it.publishedAt }
            )
            val rep = cl.members.first()
            val topKws = rep.keywords.take(3).sorted()
            val topicKey = sha1Hex(topKws.joinToString("|").ifEmpty { rep.id }).take(10)
            val distinctSources = cl.members.map { it.source }.toSet().size
            val related = cl.members.drop(1).take(5).map { m ->
                RelatedStory(m.id, m.source, m.title, m.link, m.publishedAt)
            }
            cl.members.forEachIndexed { idx, m ->
                m.topicKey = topicKey
                m.clusterSize = cl.members.size
                m.clusterSources = distinctSources
                m.clusterRank = idx
                m.relatedStories = if (idx == 0) related else emptyList()
                annotated.add(m)
            }
        }
        return annotated
    }

    private fun extractKeywords(title: String, summary: String): List<String> {
        val counts = mutableMapOf<String, Int>()
        fun scan(text: String, weight: Int) {
            for (m in TOKEN_RE.findAll(text)) {
                val raw = m.value
                if (KO_ONLY_RE.matches(raw)) {
                    val tok = stripKoParticle(raw)
                    if (tok.length < 2 || KO_STOPWORDS.contains(tok)) continue
                    counts[tok] = (counts[tok] ?: 0) + weight
                } else {
                    val low = raw.lowercase(Locale.ROOT)
                    if (low.length < 2 || EN_STOPWORDS.contains(low) || low.all { it.isDigit() }) continue
                    val disp = if (raw.length <= 4) raw.uppercase(Locale.ROOT)
                    else raw.replaceFirstChar { it.uppercaseChar() }
                    counts[disp] = (counts[disp] ?: 0) + weight
                }
            }
        }
        scan(title, 3)
        scan(summary, 1)
        return counts.entries.sortedByDescending { it.value }.take(6).map { it.key }
    }

    private fun stripKoParticle(word: String): String {
        for (suf in KO_PARTICLES) {
            if (word.length - suf.length >= 2 && word.endsWith(suf)) {
                return word.substring(0, word.length - suf.length)
            }
        }
        return word
    }

    private fun cleanHtml(raw: String, maxLen: Int): String {
        if (raw.isBlank()) return ""
        val decoded = try {
            Html.fromHtml(raw, Html.FROM_HTML_MODE_LEGACY).toString()
        } catch (_: Throwable) {
            raw.replace(TAG_RE, " ")
        }
        var norm = decoded.replace(WHITESPACE_RE, " ").trim()
        norm = YONHAP_BYLINE_RE.replace(norm, "").trim()
        norm = BOILERPLATE_RE.replace(norm, "").trim()
        if (norm.length > maxLen) {
            val cut = norm.substring(0, maxLen).substringBeforeLast(" ", norm.substring(0, maxLen))
                .trimEnd(' ', ',', '.', ';', ':', '·')
            norm = "${cut}…"
        }
        return norm
    }

    private fun parsePubDate(raw: String, fallback: Long): Long {
        if (raw.isBlank()) return fallback
        val trimmed = raw.trim()
        for (pattern in DATE_PATTERNS) {
            try {
                val sdf = SimpleDateFormat(pattern, Locale.US)
                sdf.timeZone = TimeZone.getTimeZone("UTC")
                val d = sdf.parse(trimmed)
                if (d != null) return d.time / 1000L
            } catch (_: Throwable) {
            }
        }
        return fallback
    }

    private fun httpGet(urlStr: String, timeoutMs: Int, ua: String = USER_AGENT): String? {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                instanceFollowRedirects = true
                setRequestProperty("User-Agent", ua)
                setRequestProperty("Accept-Language", "ko-KR,ko;q=0.9,en;q=0.8")
            }
            if (conn.responseCode in 200..299) {
                conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            } else null
        } catch (_: Throwable) {
            null
        } finally {
            conn?.disconnect()
        }
    }

    private fun loadTranslationCache() {
        try {
            if (!translationCacheFile.exists()) return
            val obj = JSONObject(translationCacheFile.readText(Charsets.UTF_8))
            obj.keys().forEach { k -> translationCache[k] = obj.optString(k) }
        } catch (_: Throwable) {
        }
    }

    private fun saveTranslationCache() {
        if (!translationDirty) return
        try {
            val snapshot = translationCache.entries.toList().takeLast(2200)
            val obj = JSONObject()
            for ((k, v) in snapshot) obj.put(k, v)
            translationCacheFile.writeText(obj.toString(), Charsets.UTF_8)
            translationDirty = false
        } catch (_: Throwable) {
        }
    }

    private fun loadPreferences() {
        synchronized(prefsLock) {
            try {
                if (!prefsFile.exists()) return
                val obj = JSONObject(prefsFile.readText(Charsets.UTF_8))
                obj.optJSONObject("reactions")?.let { r -> r.keys().forEach { k -> reactions[k] = r.optString(k) } }
                obj.optJSONObject("keywords")?.let { m -> m.keys().forEach { k -> keywordWeights[k] = m.optDouble(k) } }
                obj.optJSONObject("categories")?.let { m -> m.keys().forEach { k -> categoryWeights[k] = m.optDouble(k) } }
                obj.optJSONObject("sources")?.let { m -> m.keys().forEach { k -> sourceWeights[k] = m.optDouble(k) } }
                obj.optJSONObject("dislikedTopics")?.let { m -> m.keys().forEach { k -> dislikedTopics[k] = m.optLong(k) } }
                obj.optJSONArray("disabledSources")?.let { arr ->
                    for (i in 0 until arr.length()) {
                        val s = arr.optString(i).trim()
                        if (s.isNotEmpty()) disabledSources.add(s)
                    }
                }
                prefsUpdatedAt = obj.optLong("updatedAt", 0L)
            } catch (_: Throwable) {
            }
        }
    }

    private fun savePreferencesLocked() {
        try {
            prefsFile.writeText(buildPrefsJsonObject().toString(), Charsets.UTF_8)
        } catch (_: Throwable) {
        }
    }

    private fun loadLastFeedCache() {
        try {
            if (!lastFeedFile.exists()) return
            val obj = JSONObject(lastFeedFile.readText(Charsets.UTF_8))
            val cacheTs = obj.optLong("updatedAt", 0L)
            val nowSec = System.currentTimeMillis() / 1000L
            // Do not load stale multi-hour cache (prevents showing 2 stale items on reopen after days)
            if (cacheTs <= 0L || (nowSec - cacheTs) > 10800L) return

            val nArr = obj.optJSONArray("news")
            val cArr = obj.optJSONArray("community")
            val loadedNews = mutableListOf<NewsArticle>()
            val loadedComm = mutableListOf<NewsArticle>()
            if (nArr != null) {
                for (i in 0 until nArr.length()) nArr.optJSONObject(i)?.let { loadedNews.add(NewsArticle.fromJson(it)) }
            }
            if (cArr != null) {
                for (i in 0 until cArr.length()) cArr.optJSONObject(i)?.let { loadedComm.add(NewsArticle.fromJson(it)) }
            }
            if (loadedNews.isNotEmpty() || loadedComm.isNotEmpty()) {
                synchronized(dataLock) {
                    newsArticles = loadedNews
                    communityArticles = loadedComm
                    updatedAt = cacheTs
                }
            }
        } catch (_: Throwable) {
        }
    }

    private fun saveLastFeedCache(newsList: List<NewsArticle>, commList: List<NewsArticle>) {
        try {
            val nArr = JSONArray().apply { newsList.forEach { put(it.toJson()) } }
            val cArr = JSONArray().apply { commList.forEach { put(it.toJson()) } }
            val obj = JSONObject().apply {
                put("updatedAt", System.currentTimeMillis() / 1000L)
                put("news", nArr)
                put("community", cArr)
            }
            lastFeedFile.writeText(obj.toString(), Charsets.UTF_8)
        } catch (_: Throwable) {
        }
    }

    private fun sha1Hex(input: String): String {
        val digest = MessageDigest.getInstance("SHA-1").digest(input.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    private fun round2(v: Double): Double = round(v * 100.0) / 100.0

    companion object {
        private const val USER_AGENT =
            "Mozilla/5.0 (Linux; Android 15; SM-S918N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36"

        private val CATEGORY_LABELS = mapOf(
            "society" to "사회",
            "politics" to "정치",
            "economy" to "경제",
            "tech" to "테크",
            "science" to "과학",
            "global" to "국제",
            "culture" to "문화·스포츠",
            "arca" to "아카라이브",
            "reddit" to "레딧",
            "tech_comm" to "테크커뮤",
            "kr_comm" to "국내커뮤"
        )

        private val TAG_RE = Regex("<[^>]+>")
        private val WHITESPACE_RE = Regex("\\s+")
        private val IMG_SRC_RE = Regex("""<img[^>]+src=["']?(https?://[^"'\s>]+)["']?""", RegexOption.IGNORE_CASE)
        private val IMAGE_EXT_RE = Regex("""\.(jpe?g|png|webp)(\?|$)""", RegexOption.IGNORE_CASE)
        private val YONHAP_BYLINE_RE = Regex("""^\([^)]*연합뉴스\)\s*[^=]{0,30}=\s*""")
        private val BOILERPLATE_RE = Regex(
            """(무단\s*전재.*$|저작권\s*법.*$|ⓒ\s*\S+.*$|\[사진\s*=[^]]*]|\[영상\s*=[^]]*]|Read more\.?$|Continue reading\.?$)""",
            RegexOption.IGNORE_CASE
        )
        private val BREAKING_RE = Regex("""(\[속보]|\[긴급]|\[1보]|\[2보]|\bbreaking\b|\burgent\b)""", RegexOption.IGNORE_CASE)
        private val NON_WORD_RE = Regex("""[\W_]+""")
        private val TOKEN_RE = Regex("""[가-힣]{2,}|[A-Za-z][A-Za-z0-9]{1,}""")
        private val KO_ONLY_RE = Regex("""^[가-힣]+$""")
        private val HAS_KO_RE = Regex("""[가-힣]""")
        private val ARCA_META_RE = Regex("""^(\d+시간전|\d+분전|\d{2}:\d{2})""")
        private val TRAILING_COMMENT_RE = Regex("""\s*\[(\d+)]\s*$""")
        private val CLIEN_TIME_SUFFIX_RE = Regex("""\s+\d{2}:\d{2}\s+.*$""")
        private val CLIEN_YMD_SUFFIX_RE = Regex("""\s+\d{2}-\d{2}-\d{2}\s+.*$""")
        private val CLIEN_DATE_SUFFIX_RE = Regex("""\s+\d{2}-\d{2}\s+.*$""")
        private val LEADING_DIGITS_RE = Regex("""^\d{1,3}\s+""")
        private val TRAILING_DIGITS_RE = Regex("""(?:\s+\d{1,4})+\s*$""")

        private val DATE_PATTERNS = listOf(
            "EEE, dd MMM yyyy HH:mm:ss Z",
            "EEE, d MMM yyyy HH:mm:ss Z",
            "EEE, dd MMM yyyy HH:mm:ss XXX",
            "EEE, d MMM yyyy HH:mm:ss XXX",
            "EEE, dd MMM yyyy HH:mm:ss zzz",
            "EEE, d MMM yyyy HH:mm:ss zzz",
            "yyyy-MM-dd'T'HH:mm:ss'Z'",
            "yyyy-MM-dd'T'HH:mm:ssXXX",
            "yyyy-MM-dd'T'HH:mm:ssZ",
            "yyyy-MM-dd'T'HH:mm:ss.SSSXXX",
            "yyyy-MM-dd HH:mm:ss"
        )

        private val KO_PARTICLES = listOf(
            "에서는", "으로는", "에게는", "부터는", "까지는", "이라는", "라고는",
            "에서", "으로", "에게", "부터", "까지", "처럼", "보다", "마저", "조차",
            "에는", "에도", "에만", "과의", "와의", "들의", "들은", "들을", "들이",
            "은", "는", "이", "가", "을", "를", "의", "에", "로", "와", "과", "도", "만", "들"
        )

        private val KO_STOPWORDS = setOf(
            "속보", "긴급", "종합", "뉴스", "기자", "보도", "발표", "관련", "대해", "대한", "위해",
            "통해", "따라", "이후", "현재", "오늘", "어제", "내일", "올해", "내년", "지난해", "최근",
            "있다", "없다", "했다", "한다", "된다", "됐다", "하는", "되는", "있는", "없는", "것으로",
            "에서", "으로", "까지", "부터", "에게", "라며", "라고", "면서", "지만", "또는", "그리고",
            "이번", "모든", "가장", "다시", "계속", "이미", "아직", "매우", "정말", "실시간", "업데이트",
            "주요", "가운데", "측은", "밝혔다", "전했다", "말했다", "보였다", "나타났다", "알려졌다",
            "주장", "논란", "가능성", "예정", "계획", "진행", "시작", "종료", "결과", "상황", "문제",
            "세계", "글로벌", "국제", "국내", "정부", "당국", "관계자", "전문가", "현지", "시간",
            "이상", "이하", "1보", "2보", "3보", "단독", "영상", "포토", "그래픽", "인터뷰", "근황",
            "사람", "진짜", "그냥", "이유", "정도", "생각", "이야기", "게시물", "댓글", "추천"
        )

        private val EN_STOPWORDS = setOf(
            "the", "and", "for", "that", "with", "from", "this", "have", "will", "after",
            "over", "into", "about", "says", "said", "what", "when", "where", "which", "who",
            "live", "updates", "update", "breaking", "news", "world", "report", "reports",
            "more", "than", "some", "their", "they", "them", "been", "were", "being", "amid",
            "could", "would", "should", "against", "between", "under", "first", "year",
            "years", "month", "week", "today", "officials", "leaders", "new", "top", "big",
            "show", "hn", "ask", "reddit", "thread"
        )

        private val GEEKNEWS_FEED = FeedSpec(
            "geeknews", "GeekNews", "https://news.hada.io/rss/news",
            "ko", "kr", "tech_comm", 14, 1.25, "#0EA5E9"
        )

        private val NEWS_FEEDS = listOf(
            FeedSpec("yna_all", "연합뉴스", "https://www.yna.co.kr/rss/news.xml", "ko", "kr", "society", 24, 1.25, "#C81E2B"),
            FeedSpec("hani_all", "한겨레", "https://www.hani.co.kr/rss/", "ko", "kr", "society", 14, 1.1, "#0F766E"),
            FeedSpec("yna_soc", "연합뉴스 사회", "https://www.yna.co.kr/rss/society.xml", "ko", "kr", "society", 14, 1.15, "#DC2626"),
            FeedSpec("sbs_soc", "SBS 사회", "https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=03&plink=RSSREADER", "ko", "kr", "society", 10, 1.1, "#2563EB"),
            FeedSpec("hani_soc", "한겨레 사회", "https://www.hani.co.kr/rss/society/", "ko", "kr", "society", 8, 1.05, "#0D9488"),
            FeedSpec("yna_pol", "연합뉴스 정치", "https://www.yna.co.kr/rss/politics.xml", "ko", "kr", "politics", 12, 1.15, "#4F46E5"),
            FeedSpec("sbs_pol", "SBS 정치", "https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=01&plink=RSSREADER", "ko", "kr", "politics", 10, 1.1, "#1D4ED8"),
            FeedSpec("yna_eco", "연합뉴스 경제", "https://www.yna.co.kr/rss/economy.xml", "ko", "kr", "economy", 12, 1.15, "#0E9F6E"),
            FeedSpec("sbs_eco", "SBS 경제", "https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=02&plink=RSSREADER", "ko", "kr", "economy", 9, 1.05, "#059669"),
            FeedSpec("mk_eco", "매일경제", "https://www.mk.co.kr/rss/30100041/", "ko", "kr", "economy", 10, 1.1, "#D97706"),
            FeedSpec("cnbc_world", "CNBC World", "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100727362", "en", "global", "economy", 9, 1.2, "#CA8A04"),
            FeedSpec("etnews", "전자신문", "https://rss.etnews.com/Section901.xml", "ko", "kr", "tech", 12, 1.15, "#0284C7"),
            FeedSpec("bbc_tech", "BBC Tech", "https://feeds.bbci.co.uk/news/technology/rss.xml", "en", "global", "tech", 8, 1.2, "#0891B2"),
            FeedSpec("nyt_tech", "NYT Tech", "https://rss.nytimes.com/services/xml/rss/nyt/Technology.xml", "en", "global", "tech", 8, 1.25, "#2563EB"),
            FeedSpec("verge", "The Verge", "https://www.theverge.com/rss/index.xml", "en", "global", "tech", 7, 1.15, "#E11D48"),
            FeedSpec("ars", "Ars Technica", "https://feeds.arstechnica.com/arstechnica/index", "en", "global", "tech", 7, 1.15, "#EA580C"),
            FeedSpec("hani_sci", "한겨레 과학", "https://www.hani.co.kr/rss/science/", "ko", "kr", "science", 10, 1.15, "#0D9488"),
            FeedSpec("bbc_sci", "BBC Science", "https://feeds.bbci.co.uk/news/science_and_environment/rss.xml", "en", "global", "science", 9, 1.25, "#10B981"),
            FeedSpec("nyt_sci", "NYT Science", "https://rss.nytimes.com/services/xml/rss/nyt/Science.xml", "en", "global", "science", 8, 1.25, "#059669"),
            FeedSpec("scidaily", "ScienceDaily", "https://www.sciencedaily.com/rss/top/science.xml", "en", "global", "science", 8, 1.1, "#14B8A6"),
            FeedSpec("yna_intl", "연합뉴스 국제", "https://www.yna.co.kr/rss/international.xml", "ko", "global", "global", 12, 1.25, "#1F6FEB"),
            FeedSpec("sbs_intl", "SBS 국제", "https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=07&plink=RSSREADER", "ko", "global", "global", 8, 1.15, "#0284C7"),
            FeedSpec("nyt_world", "NYT World", "https://rss.nytimes.com/services/xml/rss/nyt/World.xml", "en", "global", "global", 10, 1.35, "#D97706"),
            FeedSpec("bbc_world", "BBC World", "https://feeds.bbci.co.uk/news/world/rss.xml", "en", "global", "global", 10, 1.35, "#B91C1C"),
            FeedSpec("guardian", "The Guardian", "https://www.theguardian.com/world/rss", "en", "global", "global", 8, 1.2, "#1D4ED8"),
            FeedSpec("france24", "France 24", "https://www.france24.com/en/rss", "en", "global", "global", 7, 1.1, "#0369A1"),
            FeedSpec("aljazeera", "Al Jazeera", "https://www.aljazeera.com/xml/rss/all.xml", "en", "global", "global", 7, 1.15, "#B45309"),
            FeedSpec("yna_cul", "연합뉴스 문화", "https://www.yna.co.kr/rss/culture.xml", "ko", "kr", "culture", 10, 1.05, "#DB2777"),
            FeedSpec("yna_spo", "연합뉴스 스포츠", "https://www.yna.co.kr/rss/sports.xml", "ko", "kr", "culture", 10, 1.05, "#EA580C"),
            FeedSpec("sbs_cul", "SBS 문화", "https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=08&plink=RSSREADER", "ko", "kr", "culture", 8, 1.0, "#E11D48"),
            FeedSpec("sbs_spo", "SBS 스포츠", "https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=09&plink=RSSREADER", "ko", "kr", "culture", 8, 1.0, "#F97316")
        )
    }
}
