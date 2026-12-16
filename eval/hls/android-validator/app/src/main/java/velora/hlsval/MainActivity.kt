package velora.hlsval

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.MotionEvent
import android.view.SurfaceView
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.video.VideoFrameMetadataListener
import okhttp3.OkHttpClient
import org.json.JSONObject

/**
 * Validation player for the HLS experiments. It does what the Velora app does when a citation is tapped: create a
 * player on the reel's HLS source, queue a seek to the cited start, apply it once the timeline is known and no earlier
 * than 240 ms after creation (PENDING_REEL_SEEK_DELAY_MS in reelPlaybackCoordinator.ts), then play. The host sets the
 * next citation with an intent (am start --es url ... --el targetMs ...) and then sends a real touch to the button, so
 * the tap clock starts at the touch-down event. Every step is logged as one JSON line under the tag HLSVAL.
 */
class MainActivity : Activity() {
    private val main = Handler(Looper.getMainLooper())
    private lateinit var surface: SurfaceView
    private var url = ""
    private var targetMs = 0L
    private var citationId = ""
    private var player: ExoPlayer? = null
    private var tapNs = 0L
    private var clockOffsetNs = 0L

    private fun log(type: String, vararg kv: Pair<String, Any?>) {
        val o = JSONObject().put("type", type).put("cit", citationId)
        for ((k, v) in kv) o.put(k, v)
        Log.i("HLSVAL", o.toString())
    }

    private fun apply(i: Intent) {
        i.getStringExtra("url")?.let { url = it }
        if (i.hasExtra("targetMs")) targetMs = i.getLongExtra("targetMs", 0L)
        i.getStringExtra("id")?.let { citationId = it }
        log("armed", "url" to url, "targetMs" to targetMs)
    }

    override fun onCreate(b: Bundle?) {
        super.onCreate(b)
        val root = FrameLayout(this)
        surface = SurfaceView(this)
        root.addView(surface, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        val btn = Button(this).apply { text = "open citation"; id = 1001 }
        root.addView(btn, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 220, android.view.Gravity.BOTTOM))
        btn.setOnTouchListener { _, e ->
            if (e.action == MotionEvent.ACTION_DOWN) tapNs = SystemClock.elapsedRealtimeNanos()
            false
        }
        btn.setOnClickListener { startCitation() }
        setContentView(root)
        apply(intent)
    }

    override fun onNewIntent(i: Intent) {
        super.onNewIntent(i)
        apply(i)
    }

    private fun startCitation() {
        player?.release()
        clockOffsetNs = SystemClock.elapsedRealtimeNanos() - System.nanoTime()
        val ms = { (SystemClock.elapsedRealtimeNanos() - tapNs) / 1_000_000.0 }
        val http = DefaultDataSource.Factory(this, OkHttpDataSource.Factory(OkHttpClient()))
        val p = ExoPlayer.Builder(this).build()
        player = p
        p.setVideoSurfaceView(surface)
        var seekIssuedMs = -1.0
        var seeking = false
        var done = false
        val target = targetMs
        // ExoPlayer reports frame timestamps on the stream's own clock with an offset that differs from run to run, so the
        // first frame at the target is detected structurally: the first frame rendered after the player has applied the
        // seek (the position discontinuity with reason SEEK), and the player position then equals the target.
        val seekApplied = java.util.concurrent.atomic.AtomicBoolean(false)
        var logged = 0
        p.setVideoFrameMetadataListener(VideoFrameMetadataListener { presentationTimeUs, releaseTimeNs, _, _ ->
            if (!seeking || !seekApplied.get() || done) return@VideoFrameMetadataListener
            val shownMs = (releaseTimeNs + clockOffsetNs - tapNs) / 1_000_000.0
            if (logged < 6) {
                logged++
                main.post { log("frame", "ptsMs" to presentationTimeUs / 1000.0, "shownMs" to shownMs, "posMs" to p.currentPosition) }
            }
            if (logged == 1) {
                done = true
                log("firstFrameAtTarget", "ptsMs" to presentationTimeUs / 1000.0, "tapToFrameMs" to shownMs, "seekToFrameMs" to shownMs - seekIssuedMs, "seekIssuedMs" to seekIssuedMs)
                main.postDelayed({ p.release(); if (player === p) player = null; log("done") }, 400)
            }
        })
        p.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(state: Int) = log("state", "state" to state, "t" to ms())
            override fun onPositionDiscontinuity(oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int) {
                if (reason == Player.DISCONTINUITY_REASON_SEEK && seeking) { seekApplied.set(true); log("seekApplied", "t" to ms(), "posMs" to newPosition.positionMs) }
            }
        })
        p.setMediaSource(HlsMediaSource.Factory(http).createMediaSource(MediaItem.fromUri(url)))
        p.playWhenReady = true
        p.prepare()
        log("tap", "target" to target)
        fun trySeek() {
            if (done || player !== p) return
            val ready = ms() >= 240 && (p.duration != C.TIME_UNSET || p.playbackState == Player.STATE_READY)
            if (!ready) { main.postDelayed({ trySeek() }, 10); return }
            seekIssuedMs = ms()
            seeking = true
            log("seekIssued", "t" to seekIssuedMs, "durationMs" to p.duration)
            p.seekTo(target)
        }
        main.postDelayed({ trySeek() }, 240)
        main.postDelayed({ if (!done) { done = true; log("timeout"); p.release(); if (player === p) player = null } }, 60_000)
    }
}
