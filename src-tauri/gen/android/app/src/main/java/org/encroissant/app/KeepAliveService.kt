package org.encroissant.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/**
 * Foreground service + PARTIAL_WAKE_LOCK keeping engine-vs-engine (斗蛐蛐) and
 * game review (analyze_game) running when the Android screen turns off.
 */
class KeepAliveService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    ensureNotificationChannel()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val action = intent?.action
    val tag = intent?.getStringExtra(EXTRA_TAG)?.takeIf { it.isNotBlank() } ?: "default"
    val title = intent?.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() }
      ?: "EnCroissant-Go 后台引擎运行中"

    when (action) {
      ACTION_STOP -> {
        val remaining = synchronized(activeTasks) {
          activeTasks.remove(tag)
          activeTasks.values.lastOrNull()
        }
        if (remaining == null) {
          releaseWakeLock()
          stopForegroundCompat()
          stopSelf()
          return START_NOT_STICKY
        }
        startForegroundWithTitle(remaining)
        acquireWakeLock()
      }
      else -> {
        synchronized(activeTasks) {
          activeTasks[tag] = title
        }
        startForegroundWithTitle(title)
        acquireWakeLock()
      }
    }
    return START_STICKY
  }

  override fun onDestroy() {
    synchronized(activeTasks) {
      activeTasks.clear()
    }
    releaseWakeLock()
    super.onDestroy()
  }

  private fun ensureNotificationChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
      if (nm.getNotificationChannel(CHANNEL_ID) == null) {
        val ch = NotificationChannel(
          CHANNEL_ID,
          "后台引擎运行",
          NotificationManager.IMPORTANCE_LOW,
        ).apply {
          description = "在息屏期间保持斗蛐蛐与对局分析继续运行"
          setShowBadge(false)
        }
        nm.createNotificationChannel(ch)
      }
    }
  }

  private fun buildNotification(title: String): Notification {
    val launchIntent = Intent(this, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0
    val pending = PendingIntent.getActivity(this, 0, launchIntent, pendingFlags)

    val count = synchronized(activeTasks) { activeTasks.size }
    val contentText = if (count > 1) "正在后台运行 $count 项引擎任务（息屏保活）" else "息屏期间保持引擎持续计算"

    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(R.mipmap.ic_launcher)
      .setContentTitle(title)
      .setContentText(contentText)
      .setOngoing(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setContentIntent(pending)
      .build()
  }

  private fun startForegroundWithTitle(title: String) {
    val notif = buildNotification(title)
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      } else {
        startForeground(NOTIF_ID, notif)
      }
    } catch (e: Exception) {
      Log.w(LOG_TAG, "startForeground failed", e)
    }
  }

  private fun stopForegroundCompat() {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        stopForeground(STOP_FOREGROUND_REMOVE)
      } else {
        @Suppress("DEPRECATION")
        stopForeground(true)
      }
    } catch (e: Exception) {
      Log.w(LOG_TAG, "stopForeground failed", e)
    }
  }

  private fun acquireWakeLock() {
    try {
      val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
      if (wakeLock == null) {
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG).apply {
          setReferenceCounted(false)
        }
      }
      // Refresh with a 6-hour safety timeout so a crash can never leak the lock forever.
      wakeLock?.acquire(6L * 60L * 60L * 1000L)
    } catch (e: Exception) {
      Log.w(LOG_TAG, "acquireWakeLock failed", e)
    }
  }

  private fun releaseWakeLock() {
    try {
      wakeLock?.let {
        if (it.isHeld) it.release()
      }
    } catch (e: Exception) {
      Log.w(LOG_TAG, "releaseWakeLock failed", e)
    } finally {
      wakeLock = null
    }
  }

  companion object {
    private const val LOG_TAG = "KeepAliveService"
    private const val CHANNEL_ID = "encroissant_keepalive"
    private const val NOTIF_ID = 13013
    private const val WAKE_LOCK_TAG = "EnCroissantGo:BackgroundEngine"
    private const val ACTION_START = "org.encroissant.app.action.KEEPALIVE_START"
    private const val ACTION_STOP = "org.encroissant.app.action.KEEPALIVE_STOP"
    private const val EXTRA_TAG = "tag"
    private const val EXTRA_TITLE = "title"

    private val activeTasks = LinkedHashMap<String, String>()

    @JvmStatic
    fun startFromNative(context: Context?, tag: String, title: String) {
      val appCtx = context?.applicationContext ?: return
      try {
        val intent = Intent(appCtx, KeepAliveService::class.java).apply {
          action = ACTION_START
          putExtra(EXTRA_TAG, tag)
          putExtra(EXTRA_TITLE, title)
        }
        ContextCompat.startForegroundService(appCtx, intent)
      } catch (e: Exception) {
        Log.w(LOG_TAG, "startFromNative failed for tag=$tag", e)
      }
    }

    @JvmStatic
    fun stopFromNative(context: Context?, tag: String) {
      val appCtx = context?.applicationContext ?: return
      val isEmptyAfter = synchronized(activeTasks) {
        activeTasks.remove(tag)
        activeTasks.isEmpty()
      }
      try {
        if (isEmptyAfter) {
          appCtx.stopService(Intent(appCtx, KeepAliveService::class.java))
        } else {
          val intent = Intent(appCtx, KeepAliveService::class.java).apply {
            action = ACTION_STOP
            putExtra(EXTRA_TAG, tag)
          }
          appCtx.startService(intent)
        }
      } catch (e: Exception) {
        Log.w(LOG_TAG, "stopFromNative failed for tag=$tag", e)
      }
    }
  }
}
