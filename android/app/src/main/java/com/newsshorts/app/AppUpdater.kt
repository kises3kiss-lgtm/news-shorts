package com.newsshorts.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * Lightweight zero-dependency GitHub Release in-app updater.
 * Reads releases/latest.json from public GitHub repo, downloads the signed APK into cacheDir,
 * and launches Android's native package installer via FileProvider.
 */
class AppUpdater(
    private val activity: Activity,
    private val onStatusJson: (String) -> Unit
) {
    private val executor = Executors.newSingleThreadExecutor()
    @Volatile private var busy = false

    companion object {
        private const val LATEST_JSON_URL =
            "https://raw.githubusercontent.com/kises3kiss-lgtm/news-shorts/main/releases/latest.json"
    }

    fun checkForUpdate(interactive: Boolean) {
        if (busy) return
        executor.submit {
            busy = true
            try {
                emit(JSONObject().apply {
                    put("status", "checking")
                    put("interactive", interactive)
                })
                val url = URL("$LATEST_JSON_URL?t=${System.currentTimeMillis()}")
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    connectTimeout = 8000
                    readTimeout = 8000
                    requestMethod = "GET"
                    setRequestProperty("User-Agent", "NewsShorts-Android/${BuildConfig.VERSION_NAME}")
                }
                val code = conn.responseCode
                if (code !in 200..299) {
                    emit(JSONObject().apply {
                        put("status", "error")
                        put("message", "HTTP $code")
                        put("interactive", interactive)
                    })
                    return@submit
                }
                val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                conn.disconnect()

                val meta = JSONObject(body)
                val remoteCode = meta.optInt("versionCode", 0)
                val remoteName = meta.optString("versionName", "")
                val apkUrl = meta.optString("apkUrl", "")
                val notes = meta.optString("notes", "")

                if (remoteCode > BuildConfig.VERSION_CODE && apkUrl.startsWith("https://")) {
                    emit(JSONObject().apply {
                        put("status", "available")
                        put("versionCode", remoteCode)
                        put("versionName", remoteName)
                        put("apkUrl", apkUrl)
                        put("notes", notes)
                        put("currentVersion", BuildConfig.VERSION_NAME)
                        put("interactive", interactive)
                    })
                } else {
                    emit(JSONObject().apply {
                        put("status", "up_to_date")
                        put("currentVersion", BuildConfig.VERSION_NAME)
                        put("interactive", interactive)
                    })
                }
            } catch (e: Throwable) {
                emit(JSONObject().apply {
                    put("status", "error")
                    put("message", e.message ?: "연결 실패")
                    put("interactive", interactive)
                })
            } finally {
                busy = false
            }
        }
    }

    fun downloadAndInstall(apkUrl: String) {
        if (busy || !apkUrl.startsWith("https://")) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !activity.packageManager.canRequestPackageInstalls()
        ) {
            emit(JSONObject().apply { put("status", "permission_required") })
            activity.runOnUiThread {
                try {
                    val intent = Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:${activity.packageName}")
                    )
                    activity.startActivity(intent)
                } catch (_: Throwable) {
                }
            }
            return
        }

        executor.submit {
            busy = true
            try {
                emit(JSONObject().apply {
                    put("status", "downloading")
                    put("progress", 0)
                })

                val updatesDir = File(activity.cacheDir, "updates").apply { mkdirs() }
                val outFile = File(updatesDir, "NewsShorts-latest.apk")
                if (outFile.exists()) outFile.delete()

                val conn = (URL(apkUrl).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 15000
                    readTimeout = 30000
                    instanceFollowRedirects = true
                    requestMethod = "GET"
                    setRequestProperty("User-Agent", "NewsShorts-Android/${BuildConfig.VERSION_NAME}")
                }
                if (conn.responseCode !in 200..299) {
                    emit(JSONObject().apply {
                        put("status", "error")
                        put("message", "다운로드 실패 (HTTP ${conn.responseCode})")
                        put("interactive", true)
                    })
                    return@submit
                }

                val totalBytes = conn.contentLengthLong.coerceAtLeast(1L)
                var downloaded = 0L
                var lastPct = -1

                conn.inputStream.use { input ->
                    FileOutputStream(outFile).use { output ->
                        val buf = ByteArray(16384)
                        while (true) {
                            val n = input.read(buf)
                            if (n <= 0) break
                            output.write(buf, 0, n)
                            downloaded += n
                            val pct = ((downloaded * 100) / totalBytes).toInt().coerceIn(0, 100)
                            if (pct >= lastPct + 4 || pct == 100) {
                                lastPct = pct
                                emit(JSONObject().apply {
                                    put("status", "downloading")
                                    put("progress", pct)
                                })
                            }
                        }
                    }
                }
                conn.disconnect()

                emit(JSONObject().apply { put("status", "installing") })

                val apkUri = FileProvider.getUriForFile(
                    activity,
                    "${activity.packageName}.fileprovider",
                    outFile
                )
                activity.runOnUiThread {
                    try {
                        val installIntent = Intent(Intent.ACTION_VIEW).apply {
                            setDataAndType(apkUri, "application/vnd.android.package-archive")
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        activity.startActivity(installIntent)
                    } catch (e: Throwable) {
                        emit(JSONObject().apply {
                            put("status", "error")
                            put("message", e.message ?: "설치 창 실행 실패")
                            put("interactive", true)
                        })
                    }
                }
            } catch (e: Throwable) {
                emit(JSONObject().apply {
                    put("status", "error")
                    put("message", e.message ?: "다운로드 오류")
                    put("interactive", true)
                })
            } finally {
                busy = false
            }
        }
    }

    fun shutdown() {
        executor.shutdownNow()
    }

    private fun emit(obj: JSONObject) {
        onStatusJson(obj.toString())
    }
}
