package com.newsshorts.app

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject
import java.util.Locale

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var newsEngine: NewsEngine
    private lateinit var localServer: LocalHttpServer
    private lateinit var appUpdater: AppUpdater
    private var tts: TextToSpeech? = null
    @Volatile private var ttsReady: Boolean = false

    private var safeTopDp: Int = 0
    private var safeBottomDp: Int = 0
    private var lastBackPressAt: Long = 0L

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        val insetsCtrl = WindowInsetsControllerCompat(window, window.decorView)
        insetsCtrl.isAppearanceLightStatusBars = false
        insetsCtrl.isAppearanceLightNavigationBars = false

        newsEngine = NewsEngine(applicationContext)
        newsEngine.start()

        localServer = LocalHttpServer(assets, newsEngine)
        val port = localServer.start()

        appUpdater = AppUpdater(this) { statusJson ->
            val escaped = JSONObject.quote(statusJson)
            runOnUiThread {
                if (::webView.isInitialized) {
                    webView.evaluateJavascript(
                        "if (window.__onUpdateStatus) window.__onUpdateStatus($escaped);",
                        null
                    )
                }
            }
        }

        tts = TextToSpeech(this) { status ->
            if (status == TextToSpeech.SUCCESS) {
                val res = tts?.setLanguage(Locale.KOREAN)
                tts?.setSpeechRate(1.06f)
                ttsReady = res != TextToSpeech.LANG_MISSING_DATA && res != TextToSpeech.LANG_NOT_SUPPORTED
                tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(utteranceId: String?) {}
                    override fun onDone(utteranceId: String?) {
                        notifyTtsDone(utteranceId ?: "")
                    }
                    @Deprecated("Deprecated in Java")
                    override fun onError(utteranceId: String?) {
                        notifyTtsDone(utteranceId ?: "")
                    }
                })
            }
        }

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#090A0C"))
            overScrollMode = WebView.OVER_SCROLL_NEVER
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                loadsImagesAutomatically = true
                mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                mediaPlaybackRequiresUserGesture = false
                cacheMode = WebSettings.LOAD_DEFAULT
                textZoom = 100
            }
            addJavascriptInterface(AndroidBridge(), "AndroidBridge")
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView?, url: String?) {
                    super.onPageFinished(view, url)
                    injectSafeAreaInsets()
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?
                ): Boolean {
                    val uri = request?.url ?: return false
                    if (uri.host == "127.0.0.1" || uri.host == "localhost") {
                        return false
                    }
                    openArticleUrl(uri.toString())
                    return true
                }
            }
        }

        setContentView(webView)

        ViewCompat.setOnApplyWindowInsetsListener(webView) { _, insets ->
            val sysBars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val density = resources.displayMetrics.density.coerceAtLeast(1f)
            safeTopDp = (sysBars.top / density).toInt()
            safeBottomDp = (sysBars.bottom / density).toInt()
            injectSafeAreaInsets()
            insets
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                webView.evaluateJavascript(
                    "(function(){ return window.__handleAndroidBack ? window.__handleAndroidBack() : false; })()"
                ) { result ->
                    if (result == "true") return@evaluateJavascript
                    val now = System.currentTimeMillis()
                    if (now - lastBackPressAt < 2000L) {
                        finish()
                    } else {
                        lastBackPressAt = now
                        Toast.makeText(
                            this@MainActivity,
                            "한 번 더 누르면 속보쇼츠가 종료됩니다",
                            Toast.LENGTH_SHORT
                        ).show()
                    }
                }
            }
        })

        webView.loadUrl("http://127.0.0.1:$port/")
    }

    private fun notifyTtsDone(articleId: String) {
        if (articleId.isEmpty()) return
        val quoted = JSONObject.quote(articleId)
        runOnUiThread {
            if (::webView.isInitialized) {
                webView.evaluateJavascript(
                    "if (window.__onTtsDone) window.__onTtsDone($quoted);",
                    null
                )
            }
        }
    }

    private fun injectSafeAreaInsets() {
        val js = """
            (function(){
              document.documentElement.style.setProperty('--safe-top', '${safeTopDp}px');
              document.documentElement.style.setProperty('--safe-bottom', '${safeBottomDp}px');
            })();
        """.trimIndent()
        webView.evaluateJavascript(js, null)
    }

    private fun openArticleUrl(url: String) {
        if (!url.startsWith("http://") && !url.startsWith("https://")) return
        try {
            val darkColors = CustomTabColorSchemeParams.Builder()
                .setToolbarColor(Color.parseColor("#090A0C"))
                .setNavigationBarColor(Color.parseColor("#090A0C"))
                .build()
            val tabsIntent = CustomTabsIntent.Builder()
                .setDefaultColorSchemeParams(darkColors)
                .setShowTitle(true)
                .build()
            tabsIntent.launchUrl(this, Uri.parse(url))
        } catch (_: Throwable) {
            try {
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
            } catch (_: Throwable) {
                Toast.makeText(this, "기사를 열 브라우저를 찾지 못했습니다", Toast.LENGTH_SHORT).show()
            }
        }
    }

    override fun onPause() {
        super.onPause()
        try {
            tts?.stop()
        } catch (_: Throwable) {
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        try {
            tts?.stop()
            tts?.shutdown()
        } catch (_: Throwable) {
        }
        if (::appUpdater.isInitialized) appUpdater.shutdown()
        if (::localServer.isInitialized) localServer.stop()
        if (::newsEngine.isInitialized) newsEngine.shutdown()
        if (::webView.isInitialized) webView.destroy()
    }

    inner class AndroidBridge {
        @JavascriptInterface
        fun openExternalUrl(url: String) {
            runOnUiThread { openArticleUrl(url) }
        }

        @JavascriptInterface
        fun shareArticle(title: String, url: String) {
            runOnUiThread {
                try {
                    val shareIntent = Intent(Intent.ACTION_SEND).apply {
                        type = "text/plain"
                        putExtra(Intent.EXTRA_SUBJECT, title)
                        putExtra(Intent.EXTRA_TEXT, "$title\n$url")
                    }
                    startActivity(Intent.createChooser(shareIntent, "기사 공유"))
                } catch (_: Throwable) {
                    Toast.makeText(this@MainActivity, "공유할 앱을 찾지 못했습니다", Toast.LENGTH_SHORT).show()
                }
            }
        }

        @JavascriptInterface
        fun speakText(text: String, articleId: String) {
            if (!ttsReady || text.isBlank()) {
                notifyTtsDone(articleId)
                return
            }
            runOnUiThread {
                try {
                    tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, articleId)
                } catch (_: Throwable) {
                    notifyTtsDone(articleId)
                }
            }
        }

        @JavascriptInterface
        fun stopSpeaking() {
            runOnUiThread {
                try {
                    tts?.stop()
                } catch (_: Throwable) {
                }
            }
        }

        @JavascriptInterface
        fun checkForUpdate(interactive: Boolean) {
            if (::appUpdater.isInitialized) {
                appUpdater.checkForUpdate(interactive)
            }
        }

        @JavascriptInterface
        fun downloadAndInstallUpdate(apkUrl: String) {
            if (::appUpdater.isInitialized) {
                appUpdater.downloadAndInstall(apkUrl)
            }
        }

        @JavascriptInterface
        fun setKeepScreenOn(enabled: Boolean) {
            runOnUiThread {
                if (enabled) {
                    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } else {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
            }
        }
    }
}
