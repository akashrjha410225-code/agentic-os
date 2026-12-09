package com.openagentos.service

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.IBinder
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import com.openagentos.MainActivity
import com.openagentos.core.AppState
import com.openagentos.core.ListenerState
import com.openagentos.network.BrainWebSocketClient
import com.openagentos.network.MdnsDiscovery
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.math.sqrt

class OpenAgentForegroundService : Service() {

    companion object {
        const val CHANNEL_ID = "openagent_foreground"
        const val NOTIF_ID = 1001
        const val ACTION_STOP_ALL = "com.openagentos.ACTION_STOP_ALL"
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var mdnsDiscovery: MdnsDiscovery? = null
    private var micJob: Job? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        startForeground(NOTIF_ID, buildNotification(AppState.state.value.listenerState))
        mdnsDiscovery = MdnsDiscovery(this).also { it.start() }
        BrainWebSocketClient.connect(this)

        scope.launch {
            AppState.state.collectLatest { st ->
                val nm = getSystemService(NotificationManager::class.java)
                nm?.notify(NOTIF_ID, buildNotification(st.listenerState))
                if (st.listenerState == ListenerState.OFF) {
                    stopMicLoop()
                } else {
                    startMicLoopIfPermitted()
                }
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP_ALL) {
            BrainWebSocketClient.sendPanicStop()
            stopMicLoop()
        }
        return START_STICKY
    }

    private fun startMicLoopIfPermitted() {
        if (micJob?.isActive == true) return
        if (ActivityCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
            != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        micJob = scope.launch {
            val sr = 16000
            val minBuf = AudioRecord.getMinBufferSize(
                sr,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            ).coerceAtLeast(1024)
            val recorder = try {
                AudioRecord(
                    MediaRecorder.AudioSource.MIC,
                    sr,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    minBuf
                )
            } catch (_: Exception) {
                return@launch
            }

            if (recorder.state != AudioRecord.STATE_INITIALIZED) {
                recorder.release()
                return@launch
            }

            val buf = ShortArray(512)
            try {
                recorder.startRecording()
                while (isActive && AppState.state.value.listenerState != ListenerState.OFF) {
                    val read = recorder.read(buf, 0, buf.size)
                    if (read > 0) {
                        var sum = 0.0
                        for (i in 0 until read) {
                            val v = buf[i] / 32768.0
                            sum += v * v
                        }
                        val rms = (sqrt(sum / read) * 4.0).toFloat().coerceIn(0f, 1f)
                        AppState.update { it.copy(audioRms = rms) }
                    }
                }
            } finally {
                try {
                    recorder.stop()
                } catch (_: Exception) {
                }
                recorder.release()
            }
        }
    }

    private fun stopMicLoop() {
        micJob?.cancel()
        micJob = null
        AppState.update { it.copy(audioRms = 0f) }
    }

    private fun buildNotification(listenerState: ListenerState): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE
        )
        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, OpenAgentForegroundService::class.java).apply { action = ACTION_STOP_ALL },
            PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("OpenAgentOS Companion")
            .setContentText("Listener: ${listenerState.name} • Persistent Brain Bridge")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .setContentIntent(openIntent)
            .addAction(android.R.drawable.ic_delete, "STOP ALL", stopIntent)
            .build()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel(
                CHANNEL_ID,
                "OpenAgentOS Persistent Bridge",
                NotificationManager.IMPORTANCE_LOW
            )
            getSystemService(NotificationManager::class.java)?.createNotificationChannel(ch)
        }
    }

    override fun onDestroy() {
        stopMicLoop()
        mdnsDiscovery?.stop()
        scope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
