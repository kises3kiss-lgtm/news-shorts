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
    val accent: String,
    val publishedAt: Long,
    val isBreaking: Boolean,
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
        obj.put("accent", accent)
        obj.put("publishedAt", publishedAt)
        obj.put("isBreaking", isBreaking)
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
            return NewsArticle(
                id = obj.optString("id"),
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
                category = obj.optString("category", "kr"),
                accent = obj.optString("accent", "#E12D39"),
                publishedAt = obj.optLong("publishedAt"),
                isBreaking = obj.optBoolean("isBreaking"),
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
    private val translationCacheFile = File(filesDir, "translations.json")
    private val prefsFile = File(filesDir, "preferences.json")
    private val lastFeedFile = File(filesDir, "last_feed.json")

    private val feedPool = Executors.newFixedThreadPool(8)
    private val translatePool = Executors.newFixedThreadPool(6)
    private val scheduler: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor()

    private val dataLock = Any()
    private var articles: List<NewsArticle> = emptyList()
    private var updatedAt: Long = 0L
    @Volatile private var refreshing: Boolean = false
    private val initialLatch = CountDownLatch(1)

    private val translationCache = ConcurrentHashMap<String, String>()
    @Volatile private var translationDirty = false

    private val prefsLock = Any()
    private val reactions = mutableMapOf<String, String>()
    private val keywordWeights = mutableMapOf<String, Double>()
    private val categoryWeights = mutableMapOf<String, Double>()
    private val sourceWeights = mutableMapOf<String, Double>()
    private val dislikedTopics = mutableMapOf<String, Long>()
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
        }, 65, 65, TimeUnit.SECONDS)
    }

    fun shutdown() {
        scheduler.shutdownNow()
        feedPool.shutdownNow()
        translatePool.shutdownNow()
    }

    fun refresh() {
        synchronized(dataLock) {
            if (refreshing) return
            refreshing = true
        }
        try {
            val futures = FEEDS.map { spec ->
                feedPool.submit(Callable { fetchSingleFeed(spec) })
            }
            val raw = mutableListOf<NewsArticle>()
            for (f in futures) {
                try {
                    raw.addAll(f.get(12, TimeUnit.SECONDS))
                } catch (_: Throwable) {
                }
            }

            if (raw.isEmpty()) return

            // Exact link / near-exact title deduplication
            val priority = mapOf("global" to 3, "economy" to 2, "kr" to 1)
            val byKey = LinkedHashMap<String, NewsArticle>()
            for (item in raw) {
                val normTitle = item.originalTitle.lowercase(Locale.ROOT)
                    .replace(NON_WORD_RE, "").take(36)
                val linkKey = item.link.substringBefore("?")
                val existing = byKey[linkKey] ?: byKey[normTitle]
                if (existing != null) {
                    val pNew = priority[item.category] ?: 0
                    val pOld = priority[existing.category] ?: 0
                    if (pNew > pOld) {
                        if (item.image.isEmpty() && existing.image.isNotEmpty()) {
                            item.image = existing.image
                        }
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
            val sortedUnique = uniqueMap.values.sortedByDescending { it.publishedAt }

            val krPool = sortedUnique.filter { it.lang == "ko" }.take(50)
            val enPool = sortedUnique.filter { it.lang == "en" }.take(42)

            // Translate international English headlines & summaries in parallel
            val transFutures = enPool.map { item ->
                translatePool.submit(Callable { translateArticle(item) })
            }
            val enTranslated = mutableListOf<NewsArticle>()
            for (tf in transFutures) {
                try {
                    enTranslated.add(tf.get(8, TimeUnit.SECONDS))
                } catch (_: Throwable) {
                }
            }
            saveTranslationCache()

            val combined = (krPool + enTranslated).map { item ->
                item.keywords = extractKeywords(item.title, item.summary)
                item
            }

            val clustered = clusterByTopic(combined)

            synchronized(dataLock) {
                articles = clustered
                updatedAt = System.currentTimeMillis() / 1000L
            }
            saveLastFeedCache(clustered)
        } finally {
            synchronized(dataLock) {
                refreshing = false
            }
        }
    }

    fun getSnapshotJson(
        mode: String = "major",
        category: String = "all",
        reduceDuplicates: Boolean = true,
        includeRaw: Boolean = false
    ): String {
        // On cold first install with no cache, wait briefly for initial live fetch
        if (articles.isEmpty()) {
            try {
                initialLatch.await(11, TimeUnit.SECONDS)
            } catch (_: InterruptedException) {
            }
        }

        val allItems: List<NewsArticle>
        val ts: Long
        val isRef: Boolean
        synchronized(dataLock) {
            allItems = articles.map { it.copy() }
            ts = updatedAt
            isRef = refreshing
        }

        var pool = when (category) {
            "kr" -> allItems.filter { it.lang == "ko" }
            "en" -> allItems.filter { it.lang == "en" }
            "global" -> allItems.filter { it.region == "global" }
            "economy" -> allItems.filter { it.category == "economy" }
            else -> allItems
        }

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
                    iScore * 0.65
            )
        }

        val finalList: List<NewsArticle> = if (mode == "live") {
            pool.sortedWith(
                compareByDescending<NewsArticle> { if (it.interestScore <= -5.0) 0 else 1 }
                    .thenByDescending { it.publishedAt }
            )
        } else {
            val ranked = pool.sortedByDescending { it.majorScore }
            if (category == "all") {
                val kr = ranked.filter { it.lang == "ko" }
                val en = ranked.filter { it.lang == "en" }
                val mixed = mutableListOf<NewsArticle>()
                var i = 0
                var j = 0
                while (i < kr.size || j < en.size) {
                    if (i < kr.size) mixed.add(kr[i++])
                    if (j < en.size) mixed.add(en[j++])
                }
                mixed
            } else {
                ranked
            }
        }

        val out = JSONObject().apply {
            put("mode", mode)
            put("category", category)
            put("reduceDuplicates", reduceDuplicates)
            put("collapsedCount", collapsedCount)
            put("updatedAt", ts)
            put("refreshing", isRef)
            put("totalRaw", allItems.size)
            val itemsArr = JSONArray()
            for (it in finalList) itemsArr.put(it.toJson())
            put("items", itemsArr)
            if (includeRaw) {
                val rawArr = JSONArray()
                for (it in allItems) {
                    val (sc, rc) = scoreArticle(it)
                    it.interestScore = sc
                    it.reaction = rc
                    rawArr.put(it.toJson())
                }
                put("rawItems", rawArr)
            }
        }
        return out.toString()
    }

    fun getPreferencesJson(): String {
        synchronized(prefsLock) {
            return buildPrefsJsonObject().toString()
        }
    }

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
            if (prev == "like") {
                applyDeltaLocked(keywords, category, source, topicKey, -1.0, false)
            } else if (prev == "dislike") {
                applyDeltaLocked(keywords, category, source, topicKey, +1.0, true)
            }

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

            if (reactions.size > 600) {
                val toDrop = reactions.keys.take(reactions.size - 500)
                toDrop.forEach { reactions.remove(it) }
            }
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
            if (sign < 0 && wasDislike) {
                dislikedTopics[topicKey] = System.currentTimeMillis() / 1000L
            } else if (sign > 0 && wasDislike) {
                dislikedTopics.remove(topicKey)
            }
        }
    }

    private fun scoreArticle(item: NewsArticle): Pair<Double, String?> {
        synchronized(prefsLock) {
            var score = 0.0
            for (kw in item.keywords) {
                score += keywordWeights[kw] ?: 0.0
            }
            score += categoryWeights[item.category] ?: 0.0
            score += sourceWeights[item.source] ?: 0.0
            if (item.topicKey.isNotEmpty() && dislikedTopics.containsKey(item.topicKey)) {
                score -= 6.0
            }
            val react = reactions[item.id]
            if (react == "dislike") score -= 10.0
            return Pair(round2(score), react)
        }
    }

    private fun buildPrefsJsonObject(): JSONObject {
        return JSONObject().apply {
            put("reactions", JSONObject(reactions as Map<*, *>))
            put("keywords", JSONObject(keywordWeights as Map<*, *>))
            put("categories", JSONObject(categoryWeights as Map<*, *>))
            put("sources", JSONObject(sourceWeights as Map<*, *>))
            put("dislikedTopics", JSONObject(dislikedTopics as Map<*, *>))
            put("updatedAt", prefsUpdatedAt)
        }
    }

    private fun fetchSingleFeed(spec: FeedSpec): List<NewsArticle> {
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
                                tag == "description" || tag == "summary" -> {
                                    if (desc.isEmpty()) desc = safeNextText(parser)
                                }
                                tag == "pubdate" || tag == "published" || tag == "updated" -> {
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
                            var cleanSum = cleanHtml(desc, 240)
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

                                val isBreaking = BREAKING_RE.containsMatchIn(cleanTitle) || (nowSec - pubSec <= 2700)
                                val id = sha1Hex("$link|$cleanTitle").take(12)

                                result.add(
                                    NewsArticle(
                                        id = id,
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
                                        accent = spec.accent,
                                        publishedAt = pubSec,
                                        isBreaking = isBreaking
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

    private fun safeNextText(parser: XmlPullParser): String {
        return try {
            parser.nextText() ?: ""
        } catch (_: Throwable) {
            ""
        }
    }

    private fun translateArticle(item: NewsArticle): NewsArticle {
        if (item.lang != "en") return item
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
        val (trSum, ok2) = if (item.originalSummary.isNotEmpty()) {
            translateEnToKo(item.originalSummary)
        } else {
            Pair("", false)
        }
        item.title = trTitle
        item.summary = trSum
        item.translated = ok1 || ok2
        return item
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
            } else {
                Pair(text, false)
            }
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

    private fun httpGet(urlStr: String, timeoutMs: Int): String? {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                instanceFollowRedirects = true
                setRequestProperty("User-Agent", USER_AGENT)
                setRequestProperty("Accept", "application/rss+xml, application/xml, text/xml, application/json, */*")
            }
            if (conn.responseCode in 200..299) {
                conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            } else {
                null
            }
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
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                translationCache[k] = obj.optString(k)
            }
        } catch (_: Throwable) {
        }
    }

    private fun saveTranslationCache() {
        if (!translationDirty) return
        try {
            val snapshot = translationCache.entries.toList().takeLast(1400)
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
                obj.optJSONObject("reactions")?.let { r ->
                    r.keys().forEach { k -> reactions[k] = r.optString(k) }
                }
                obj.optJSONObject("keywords")?.let { m ->
                    m.keys().forEach { k -> keywordWeights[k] = m.optDouble(k) }
                }
                obj.optJSONObject("categories")?.let { m ->
                    m.keys().forEach { k -> categoryWeights[k] = m.optDouble(k) }
                }
                obj.optJSONObject("sources")?.let { m ->
                    m.keys().forEach { k -> sourceWeights[k] = m.optDouble(k) }
                }
                obj.optJSONObject("dislikedTopics")?.let { m ->
                    m.keys().forEach { k -> dislikedTopics[k] = m.optLong(k) }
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
            val arr = obj.optJSONArray("items") ?: return
            val loaded = mutableListOf<NewsArticle>()
            for (i in 0 until arr.length()) {
                val itemObj = arr.optJSONObject(i) ?: continue
                loaded.add(NewsArticle.fromJson(itemObj))
            }
            if (loaded.isNotEmpty()) {
                synchronized(dataLock) {
                    articles = loaded
                    updatedAt = obj.optLong("updatedAt", System.currentTimeMillis() / 1000L)
                }
            }
        } catch (_: Throwable) {
        }
    }

    private fun saveLastFeedCache(list: List<NewsArticle>) {
        try {
            val arr = JSONArray()
            for (it in list) arr.put(it.toJson())
            val obj = JSONObject().apply {
                put("updatedAt", System.currentTimeMillis() / 1000L)
                put("items", arr)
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

        private val TAG_RE = Regex("<[^>]+>")
        private val WHITESPACE_RE = Regex("\\s+")
        private val IMG_SRC_RE = Regex("""<img[^>]+src=["']([^"']+)["']""", RegexOption.IGNORE_CASE)
        private val IMAGE_EXT_RE = Regex("""\.(jpe?g|png|webp)(\?|$)""", RegexOption.IGNORE_CASE)
        private val YONHAP_BYLINE_RE = Regex("""^\([^)]*연합뉴스\)\s*[^=]{0,30}=\s*""")
        private val BREAKING_RE = Regex(
            """(\[속보]|\[긴급]|\[1보]|\[2보]|\[종합]|\bbreaking\b|\blive updates?\b|\burgent\b)""",
            RegexOption.IGNORE_CASE
        )
        private val NON_WORD_RE = Regex("""[\W_]+""")
        private val TOKEN_RE = Regex("""[가-힣]{2,}|[A-Za-z][A-Za-z0-9]{1,}""")
        private val KO_ONLY_RE = Regex("""^[가-힣]+$""")

        private val DATE_PATTERNS = listOf(
            "EEE, dd MMM yyyy HH:mm:ss Z",
            "EEE, dd MMM yyyy HH:mm:ss zzz",
            "yyyy-MM-dd'T'HH:mm:ss'Z'",
            "yyyy-MM-dd'T'HH:mm:ssXXX",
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
            "이상", "이하", "1보", "2보", "3보", "단독", "영상", "포토", "그래픽", "인터뷰"
        )

        private val EN_STOPWORDS = setOf(
            "the", "and", "for", "that", "with", "from", "this", "have", "will", "after",
            "over", "into", "about", "says", "said", "what", "when", "where", "which", "who",
            "live", "updates", "update", "breaking", "news", "world", "report", "reports",
            "more", "than", "some", "their", "they", "them", "been", "were", "being", "amid",
            "could", "would", "should", "against", "between", "under", "first", "year",
            "years", "month", "week", "today", "officials", "leaders", "new", "top", "big"
        )

        private val FEEDS = listOf(
            FeedSpec("yonhap_all", "연합뉴스", "https://www.yna.co.kr/rss/news.xml", "ko", "kr", "kr", 16, 1.25, "#C81E2B"),
            FeedSpec("yonhap_intl", "연합뉴스 국제", "https://www.yna.co.kr/rss/international.xml", "ko", "global", "global", 14, 1.2, "#1F6FEB"),
            FeedSpec("yonhap_econ", "연합뉴스 경제", "https://www.yna.co.kr/rss/economy.xml", "ko", "kr", "economy", 10, 1.1, "#0E9F6E"),
            FeedSpec("sbs_news", "SBS 뉴스", "https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=01&plink=RSSREADER", "ko", "kr", "kr", 12, 1.15, "#2563EB"),
            FeedSpec("sbs_intl", "SBS 국제", "https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=07&plink=RSSREADER", "ko", "global", "global", 10, 1.15, "#0284C7"),
            FeedSpec("sbs_econ", "SBS 경제", "https://news.sbs.co.kr/news/SectionRssFeed.do?sectionId=02&plink=RSSREADER", "ko", "kr", "economy", 10, 1.05, "#059669"),
            FeedSpec("nyt_world", "NYT World", "https://rss.nytimes.com/services/xml/rss/nyt/World.xml", "en", "global", "global", 12, 1.35, "#D97706"),
            FeedSpec("bbc_world", "BBC World", "https://feeds.bbci.co.uk/news/world/rss.xml", "en", "global", "global", 12, 1.35, "#B91C1C"),
            FeedSpec("bbc_tech", "BBC Tech", "https://feeds.bbci.co.uk/news/technology/rss.xml", "en", "global", "economy", 8, 1.1, "#0D9488"),
            FeedSpec("guardian_world", "The Guardian", "https://www.theguardian.com/world/rss", "en", "global", "global", 10, 1.2, "#1D4ED8"),
            FeedSpec("france24", "France 24", "https://www.france24.com/en/rss", "en", "global", "global", 8, 1.1, "#0369A1"),
            FeedSpec("cnbc_world", "CNBC World", "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100727362", "en", "global", "economy", 10, 1.2, "#CA8A04"),
            FeedSpec("aljazeera", "Al Jazeera", "https://www.aljazeera.com/xml/rss/all.xml", "en", "global", "global", 9, 1.15, "#B45309")
        )
    }
}
