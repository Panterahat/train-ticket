package com.bdrail.matrix

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.ProgressBar
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import com.google.android.material.floatingactionbutton.ExtendedFloatingActionButton
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

class MainActivity : AppCompatActivity() {

    companion object {
        const val WEB_APP_URL = "https://train.raverahat.com"
        const val OFFICIAL_SITE_URL = "https://eticket.railway.gov.bd/"
        const val OFFICIAL_HOST = "eticket.railway.gov.bd"
    }

    private lateinit var webView: WebView
    private lateinit var progressBar: ProgressBar
    private lateinit var swipeRefreshLayout: SwipeRefreshLayout
    private lateinit var fabSwitch: ExtendedFloatingActionButton

    private var currentUrl: String = WEB_APP_URL

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.webView)
        progressBar = findViewById(R.id.progressBar)
        swipeRefreshLayout = findViewById(R.id.swipeRefreshLayout)
        fabSwitch = findViewById(R.id.fabSwitch)

        setupWebView()
        setupSwipeRefresh()
        setupFab()
        setupBackHandler()

        webView.loadUrl(WEB_APP_URL)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        val settings: WebSettings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
        settings.setSupportZoom(true)
        settings.builtInZoomControls = true
        settings.displayZoomControls = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE

        webView.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                progressBar.visibility = View.VISIBLE
                url?.let {
                    currentUrl = it
                    updateFabState(it)
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                progressBar.visibility = View.GONE
                swipeRefreshLayout.isRefreshing = false
                url?.let {
                    currentUrl = it
                    updateFabState(it)
                }
            }

            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                val url = request?.url?.toString() ?: return false
                val host = request.url?.host ?: ""

                if (host.contains(OFFICIAL_HOST) || url.startsWith(WEB_APP_URL)) {
                    return false
                }

                return try {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                    true
                } catch (e: Exception) {
                    false
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                super.onProgressChanged(view, newProgress)
                progressBar.progress = newProgress
                if (newProgress == 100) {
                    progressBar.visibility = View.GONE
                } else {
                    progressBar.visibility = View.VISIBLE
                }
            }
        }
    }

    private fun setupSwipeRefresh() {
        swipeRefreshLayout.setOnRefreshListener {
            webView.reload()
        }
        swipeRefreshLayout.setColorSchemeResources(R.color.emerald_500)
    }

    private fun setupFab() {
        fabSwitch.setOnClickListener {
            if (isOfficialSite(currentUrl)) {
                extractAndSyncSession()
            } else {
                webView.loadUrl(OFFICIAL_SITE_URL)
                Toast.makeText(
                    this,
                    "Navigating to Official Railway Site. Log in, then tap the FAB to sync!",
                    Toast.LENGTH_LONG
                ).show()
            }
        }
    }

    private fun isOfficialSite(url: String): Boolean {
        return Uri.parse(url).host?.contains(OFFICIAL_HOST) == true
    }

    private fun updateFabState(url: String) {
        if (isOfficialSite(url)) {
            fabSwitch.text = getString(R.string.switch_to_matrix)
            fabSwitch.setIconResource(android.R.drawable.ic_menu_rotate)
        } else {
            fabSwitch.text = getString(R.string.switch_to_official)
            fabSwitch.setIconResource(android.R.drawable.ic_menu_send)
        }
    }

    private fun extractAndSyncSession() {
        val jsSnippet = """
            (function() {
                try {
                    var k = ["token", "access_token", "auth_token", "rail_token"];
                    var dk = ["x-device-key", "ssdk", "s_sdk", "device_key", "device-key", "deviceKey"];
                    var di = ["x-device-id", "uudid", "uuid", "device_id", "device-id", "deviceId"];
                    var g = function(a) {
                        for (var i = 0; i < a.length; i++) {
                            var v = localStorage.getItem(a[i]);
                            if (v) {
                                if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
                                return v.trim();
                            }
                        }
                        return "";
                    };
                    var t = g(k), k1 = g(dk), d1 = g(di);
                    if (!t) return "NO_SESSION";
                    return JSON.stringify({token: t, deviceKey: k1, deviceId: d1});
                } catch(e) {
                    return "ERROR";
                }
            })()
        """.trimIndent()

        webView.evaluateJavascript(jsSnippet, ValueCallback { result ->
            val cleanResult = result?.trim()?.removeSurrounding("\"")?.replace("\\\"", "\"")
            if (cleanResult.isNullOrEmpty() || cleanResult == "NO_SESSION") {
                Toast.makeText(
                    this,
                    "No active session found on eticket.railway.gov.bd. Please sign in first!",
                    Toast.LENGTH_LONG
                ).show()
            } else if (cleanResult == "ERROR") {
                Toast.makeText(this, "Failed to read session storage.", Toast.LENGTH_SHORT).show()
            } else {
                try {
                    val encodedSession = URLEncoder.encode(cleanResult, StandardCharsets.UTF_8.name())
                    val targetUrl = "$WEB_APP_URL#session=$encodedSession"
                    webView.loadUrl(targetUrl)
                    Toast.makeText(this, "⚡ Session Synced to BD Rail Matrix!", Toast.LENGTH_SHORT).show()
                } catch (e: Exception) {
                    Toast.makeText(this, "Error building session URL", Toast.LENGTH_SHORT).show()
                }
            }
        })
    }

    private fun setupBackHandler() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    finish()
                }
            }
        })
    }
}
