package org.encroissant.app

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.content.ContextCompat
import android.os.Bundle
import android.util.Log
import android.view.WindowManager
import androidx.activity.enableEdgeToEdge
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.io.File
import java.io.FileOutputStream
import org.json.JSONObject

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    // Unpack APK-bundled engine weights (assets/weights/) into <dataDir>/engines/weights/
    // before the WebView/Rust side starts, so the frontend finds them on disk.
    unpackBundledWeights()
    super.onCreate(savedInstanceState)

    WindowCompat.setDecorFitsSystemWindows(window, false)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      val lp = window.attributes
      lp.layoutInDisplayCutoutMode =
        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
      window.attributes = lp
    }
    hideSystemBars()
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webView.addJavascriptInterface(KeepAliveJsBridge(this), "AndroidKeepAlive")
  }

  internal fun ensureNotificationPermission() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
      if (!granted) {
        runOnUiThread {
          try {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS)) {}
          } catch (_: Exception) {}
        }
      }
    }
  }

  private class KeepAliveJsBridge(private val activity: MainActivity) {
    @JavascriptInterface
    fun start(tag: String, title: String) {
      activity.ensureNotificationPermission()
      KeepAliveService.startFromNative(activity.applicationContext, tag, title)
    }

    @JavascriptInterface
    fun stop(tag: String) {
      KeepAliveService.stopFromNative(activity.applicationContext, tag)
    }
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) {
      hideSystemBars()
    }
  }

  /**
   * Copies assets/weights/<name> to <dataDir>/engines/weights/<name> (tmp file + rename).
   * AAPT extracts assets ending in ".gz" (stripping the extension), so gzip weights are stored
   * in the APK as "<name>.bin" and written back out under their real "<name>".
   * Skips files already present with the size recorded in assets/weights/manifest.json and in
   * the marker written next to them, so the copy only happens once per install/update.
   */
  private fun unpackBundledWeights() {
    val tag = "BundledWeights"
    try {
      val manifestText =
        assets.open("weights/manifest.json").bufferedReader().use { it.readText() }
      val files = JSONObject(manifestText).getJSONArray("files")
      // Tauri v2's appDataDir() on Android is Context.dataDir (/data/user/0/<pkg>), NOT filesDir
      // (/data/user/0/<pkg>/files). The frontend looks for weights in <appDataDir>/engines/weights,
      // so unpack there. minSdk is 24, so Context.getDataDir() is always available.
      val weightsDir = File(File(dataDir, "engines"), "weights")
      if (!weightsDir.isDirectory && !weightsDir.mkdirs()) {
        Log.w(tag, "Could not create " + weightsDir.absolutePath)
        return
      }
      val markerFile = File(weightsDir, ".bundled-weights-native.json")
      val marker =
        try {
          if (markerFile.isFile) JSONObject(markerFile.readText()) else JSONObject()
        } catch (e: Exception) {
          JSONObject()
        }
      var markerChanged = false

      for (i in 0 until files.length()) {
        val entry = files.getJSONObject(i)
        val name = entry.getString("name")
        val size = entry.getLong("size")
        val sha = entry.optString("sha256", "")
        if (name.contains("/") || name.contains("..")) continue
        val dest = File(weightsDir, name)
        val recorded = marker.optJSONObject(name)
        if (
          dest.isFile &&
            dest.length() == size &&
            recorded != null &&
            recorded.optString("sha256") == sha &&
            recorded.optLong("size", -1) == size
        ) {
          continue
        }
        val assetName = if (name.endsWith(".gz")) "weights/" + name + ".bin" else "weights/" + name
        val tmp = File(weightsDir, name + ".native.tmp")
        try {
          assets.open(assetName).use { input ->
            FileOutputStream(tmp).use { output ->
              input.copyTo(output, 1 shl 20)
              output.fd.sync()
            }
          }
          if (tmp.length() != size) {
            Log.w(tag, name + ": copied " + tmp.length() + " bytes, expected " + size)
            tmp.delete()
            continue
          }
          if (dest.exists() && !dest.delete()) {
            Log.w(tag, "Could not replace " + dest.absolutePath)
            tmp.delete()
            continue
          }
          if (!tmp.renameTo(dest)) {
            Log.w(tag, "Could not rename into " + dest.absolutePath)
            tmp.delete()
            continue
          }
          marker.put(name, JSONObject().put("size", size).put("sha256", sha))
          markerChanged = true
          Log.i(tag, "Unpacked " + name + " (" + size + " bytes) to " + dest.absolutePath)
        } catch (e: Exception) {
          Log.w(tag, "Failed to unpack " + name, e)
          tmp.delete()
        }
      }
      if (markerChanged) {
        try {
          markerFile.writeText(marker.toString())
        } catch (e: Exception) {
          Log.w(tag, "Failed to write marker", e)
        }
      }
      removeStaleFilesDirWeights(files, weightsDir)
    } catch (e: Exception) {
      Log.w(tag, "Bundled weights unavailable", e)
    }
  }

  /**
   * Earlier builds unpacked the bundled weights into <filesDir>/engines/weights/ by mistake.
   * Once every bundled weight is present with its expected size in <dataDir>/engines/weights/,
   * delete that stale copy (about 105 MB) so it does not waste space.
   */
  private fun removeStaleFilesDirWeights(files: org.json.JSONArray, weightsDir: File) {
    val tag = "BundledWeights"
    try {
      val staleDir = File(File(filesDir, "engines"), "weights")
      if (!staleDir.isDirectory || staleDir.canonicalPath == weightsDir.canonicalPath) return
      for (i in 0 until files.length()) {
        val entry = files.getJSONObject(i)
        val dest = File(weightsDir, entry.getString("name"))
        if (!dest.isFile || dest.length() != entry.getLong("size")) return
      }
      // Preserve the only copy of a legacy Stockfish network before removing the old directory.
      val sfName = "nn-1a298aa575a0.nnue"
      val sfSize = 98511183L
      val legacySf = File(staleDir, sfName)
      val currentSf = File(weightsDir, sfName)
      if (
        legacySf.isFile && legacySf.length() == sfSize &&
          !(currentSf.isFile && currentSf.length() == sfSize)
      ) {
        val tmp = File(weightsDir, sfName + ".legacy.tmp")
        try {
          legacySf.inputStream().use { input ->
            FileOutputStream(tmp).use { output -> input.copyTo(output, 1 shl 20); output.fd.sync() }
          }
          if (currentSf.exists() && !currentSf.delete()) throw java.io.IOException("Cannot replace " + currentSf)
          if (!tmp.renameTo(currentSf)) throw java.io.IOException("Cannot move legacy network")
        } catch (e: Exception) {
          tmp.delete()
          Log.w(tag, "Keeping legacy Stockfish network", e)
          return
        }
      }
      if (staleDir.deleteRecursively()) {
        Log.i(tag, "Removed stale " + staleDir.absolutePath)
      } else {
        Log.w(tag, "Could not remove stale " + staleDir.absolutePath)
      }
      val staleEngines = staleDir.parentFile
      if (staleEngines != null && staleEngines.isDirectory && staleEngines.list()?.isEmpty() == true) {
        staleEngines.delete()
      }
    } catch (e: Exception) {
      Log.w(tag, "Failed to clean stale weights", e)
    }
  }

  private fun hideSystemBars() {
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    controller.systemBarsBehavior =
      WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    controller.hide(WindowInsetsCompat.Type.systemBars())
  }
}
