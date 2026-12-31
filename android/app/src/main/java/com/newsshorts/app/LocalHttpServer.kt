package com.newsshorts.app

import android.content.res.AssetManager
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.util.Locale
import java.util.concurrent.Executors

/**
 * Lightweight in-process loopback HTTP/1.1 server bound strictly to 127.0.0.1:0.
 * Serves bundled WebView UI assets and on-device NewsEngine JSON API with zero external server.
 */
class LocalHttpServer(
    private val assets: AssetManager,
    private val engine: NewsEngine
) {
    private var serverSocket: ServerSocket? = null
    private val workerPool = Executors.newCachedThreadPool()
    @Volatile private var running = false

    val port: Int
        get() = serverSocket?.localPort ?: 0

    fun start(): Int {
        val ss = ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"))
        serverSocket = ss
        running = true
        workerPool.submit {
            while (running) {
                try {
                    val client = ss.accept()
                    workerPool.submit { handleClient(client) }
                } catch (_: Throwable) {
                    if (!running) break
                }
            }
        }
        return ss.localPort
    }

    fun stop() {
        running = false
        try {
            serverSocket?.close()
        } catch (_: Throwable) {
        }
        workerPool.shutdownNow()
    }

    private fun handleClient(socket: Socket) {
        socket.use { sock ->
            try {
                sock.soTimeout = 15_000
                val input = BufferedInputStream(sock.getInputStream())
                val requestLine = readLine(input) ?: return
                val parts = requestLine.split(" ")
                if (parts.size < 2) return
                val method = parts[0].uppercase(Locale.ROOT)
                val fullPath = parts[1]

                var contentLength = 0
                while (true) {
                    val line = readLine(input) ?: break
                    if (line.isEmpty()) break
                    val idx = line.indexOf(':')
                    if (idx > 0) {
                        val name = line.substring(0, idx).trim().lowercase(Locale.ROOT)
                        val value = line.substring(idx + 1).trim()
                        if (name == "content-length") {
                            contentLength = value.toIntOrNull() ?: 0
                        }
                    }
                }

                val bodyBytes = if (contentLength > 0 && contentLength <= 200_000) {
                    val buf = ByteArray(contentLength)
                    var read = 0
                    while (read < contentLength) {
                        val n = input.read(buf, read, contentLength - read)
                        if (n <= 0) break
                        read += n
                    }
                    buf
                } else {
                    ByteArray(0)
                }

                val qIdx = fullPath.indexOf('?')
                val path = if (qIdx >= 0) fullPath.substring(0, qIdx) else fullPath
                val query = if (qIdx >= 0) parseQuery(fullPath.substring(qIdx + 1)) else emptyMap()
                val out = sock.getOutputStream()

                route(method, path, query, bodyBytes, out)
            } catch (_: Throwable) {
            }
        }
    }

    private fun route(
        method: String,
        path: String,
        query: Map<String, String>,
        bodyBytes: ByteArray,
        out: OutputStream
    ) {
        when {
            method == "GET" && path == "/api/news" -> {
                val mode = when (query["mode"]) {
                    "live" -> "live"
                    "community" -> "community"
                    else -> "major"
                }
                val category = query["category"] ?: "all"
                val dedup = query["dedup"] !in setOf("0", "false", "off")
                val includeRaw = query["raw"] in setOf("1", "true")
                sendJson(out, engine.getSnapshotJson(mode, category, dedup, includeRaw))
            }
            method == "POST" && path == "/api/refresh" -> {
                engine.refresh()
                val mode = when (query["mode"]) {
                    "live" -> "live"
                    "community" -> "community"
                    else -> "major"
                }
                val category = query["category"] ?: "all"
                val dedup = query["dedup"] !in setOf("0", "false", "off")
                val includeRaw = query["raw"] in setOf("1", "true")
                sendJson(out, engine.getSnapshotJson(mode, category, dedup, includeRaw))
            }
            method == "GET" && path == "/api/article-summary" -> {
                val url = query["url"] ?: ""
                val title = query["title"] ?: ""
                val lang = query["lang"] ?: "ko"
                sendJson(out, engine.summarizeArticleJson(url, title, lang))
            }
            method == "GET" && path == "/api/app-info" -> {
                val info = JSONObject().apply {
                    put("versionCode", BuildConfig.VERSION_CODE)
                    put("versionName", BuildConfig.VERSION_NAME)
                    put("isAndroid", true)
                }.toString()
                sendJson(out, info)
            }
            method == "GET" && path == "/api/preferences" -> {
                sendJson(out, engine.getPreferencesJson())
            }
            method == "POST" && path == "/api/reaction" -> {
                val obj = try {
                    JSONObject(String(bodyBytes, Charsets.UTF_8))
                } catch (_: Throwable) {
                    JSONObject()
                }
                val articleId = obj.optString("articleId").trim()
                val reaction = obj.optString("reaction", "none").trim()
                if (articleId.isEmpty() || reaction !in setOf("like", "dislike", "none")) {
                    sendJson(out, """{"error":"invalid payload"}""", 400)
                    return
                }
                val kwList = mutableListOf<String>()
                obj.optJSONArray("keywords")?.let { arr ->
                    for (i in 0 until arr.length()) {
                        val s = arr.optString(i).trim()
                        if (s.isNotEmpty()) kwList.add(s)
                    }
                }
                val res = engine.recordReaction(
                    articleId = articleId,
                    reaction = reaction,
                    keywords = kwList,
                    category = obj.optString("category"),
                    source = obj.optString("source"),
                    topicKey = obj.optString("topicKey")
                )
                sendJson(out, res)
            }
            method == "POST" && path == "/api/preferences/add-keyword" -> {
                val obj = try {
                    JSONObject(String(bodyBytes, Charsets.UTF_8))
                } catch (_: Throwable) {
                    JSONObject()
                }
                sendJson(out, engine.setKeyword(obj.optString("keyword").trim(), obj.optDouble("weight", 4.0)))
            }
            method == "POST" && path == "/api/preferences/toggle-source" -> {
                val obj = try {
                    JSONObject(String(bodyBytes, Charsets.UTF_8))
                } catch (_: Throwable) {
                    JSONObject()
                }
                sendJson(out, engine.toggleSource(obj.optString("source").trim(), obj.optBoolean("disabled", false)))
            }
            method == "POST" && path == "/api/preferences/remove-keyword" -> {
                val obj = try {
                    JSONObject(String(bodyBytes, Charsets.UTF_8))
                } catch (_: Throwable) {
                    JSONObject()
                }
                sendJson(out, engine.removeKeyword(obj.optString("keyword").trim()))
            }
            method == "POST" && path == "/api/preferences/reset" -> {
                sendJson(out, engine.resetPreferences())
            }
            method == "GET" && path == "/favicon.ico" -> {
                sendRaw(out, 204, "text/plain", ByteArray(0))
            }
            method == "GET" -> {
                val assetName = if (path == "/" || path.isEmpty()) "index.html" else path.trimStart('/')
                if (assetName.contains("..")) {
                    sendRaw(out, 403, "text/plain", "Forbidden".toByteArray())
                    return
                }
                try {
                    val bytes = assets.open("web/$assetName").use { it.readBytes() }
                    sendRaw(out, 200, mimeFor(assetName), bytes)
                } catch (_: Throwable) {
                    sendRaw(out, 404, "text/plain", "Not Found".toByteArray())
                }
            }
            else -> sendRaw(out, 404, "text/plain", "Not Found".toByteArray())
        }
    }

    private fun sendJson(out: OutputStream, json: String, status: Int = 200) {
        sendRaw(out, status, "application/json; charset=utf-8", json.toByteArray(Charsets.UTF_8))
    }

    private fun sendRaw(out: OutputStream, status: Int, contentType: String, body: ByteArray) {
        val statusText = when (status) {
            200 -> "OK"
            204 -> "No Content"
            400 -> "Bad Request"
            403 -> "Forbidden"
            else -> "Not Found"
        }
        val header = buildString {
            append("HTTP/1.1 $status $statusText\r\n")
            append("Content-Type: $contentType\r\n")
            append("Content-Length: ${body.size}\r\n")
            append("Cache-Control: no-store\r\n")
            append("Connection: close\r\n\r\n")
        }
        out.write(header.toByteArray(Charsets.US_ASCII))
        if (body.isNotEmpty()) out.write(body)
        out.flush()
    }

    private fun mimeFor(file: String): String = when {
        file.endsWith(".html") -> "text/html; charset=utf-8"
        file.endsWith(".css") -> "text/css; charset=utf-8"
        file.endsWith(".js") -> "application/javascript; charset=utf-8"
        file.endsWith(".json") -> "application/json; charset=utf-8"
        file.endsWith(".svg") -> "image/svg+xml"
        else -> "application/octet-stream"
    }

    private fun parseQuery(qs: String): Map<String, String> {
        val map = mutableMapOf<String, String>()
        for (pair in qs.split('&')) {
            if (pair.isEmpty()) continue
            val eq = pair.indexOf('=')
            val k = if (eq >= 0) pair.substring(0, eq) else pair
            val v = if (eq >= 0) pair.substring(eq + 1) else ""
            try {
                map[URLDecoder.decode(k, "UTF-8")] = URLDecoder.decode(v, "UTF-8")
            } catch (_: Throwable) {
                map[k] = v
            }
        }
        return map
    }

    private fun readLine(input: BufferedInputStream): String? {
        val baos = ByteArrayOutputStream()
        while (true) {
            val b = input.read()
            if (b == -1) {
                return if (baos.size() == 0) null else baos.toString("UTF-8")
            }
            if (b == '\n'.code) break
            if (b != '\r'.code) baos.write(b)
        }
        return baos.toString("UTF-8")
    }
}
