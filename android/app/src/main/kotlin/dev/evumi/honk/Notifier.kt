package dev.evumi.honk

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationChannelGroup
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.StyleSpan
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.content.ContextCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import dev.evumi.honk.core.Avatar
import dev.evumi.honk.core.AvatarIcons
import dev.evumi.honk.core.Banner
import dev.evumi.honk.core.Bloub
import dev.evumi.honk.core.BloubStyle
import dev.evumi.honk.core.Bot
import dev.evumi.honk.core.BoundedRead
import dev.evumi.honk.core.Deadline
import dev.evumi.honk.core.LocalAvatars
import dev.evumi.honk.core.NotificationPlan
import dev.evumi.honk.core.SvgPath
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit

/**
 * Builds the system notifications: one NotificationChannel per bot (in a
 * "Bots" group, so the user can tune each bot in system settings), a
 * MessagingStyle notification whose sender is the bot with its avatar, and a
 * conversation shortcut per bot so Android 11+ shows it as a conversation.
 *
 * Notifications are identified by a tag: the bot and collapse id when the
 * message has one (a newer message with the same id replaces the
 * notification in place), else the message id. The tag is what LocalStore
 * keeps as the message's notification id.
 */
class Notifier(private val context: Context) {
    data class Content(
        val botId: String,
        val botName: String,
        val avatar: String,
        val messageId: Long,
        val tag: String,
        val title: String,
        val body: String,
        val group: String,
        val level: String,
        val date: Long,
        val muted: Boolean,
        /** Whether this notification was silenced by mute/snooze/quiet hours (separate from foreground suppression). */
        val silenced: Boolean = muted,
        val url: String = "",
        val copy: String = "",
        val open: String = "",
        val image: String = "",
        /** At most this long (ms in all) for the picture and the avatar downloads, which run at the same time. */
        val imageBudgetMs: Long = 10_000,
    )

    private val manager = NotificationManagerCompat.from(context)

    fun canPost(): Boolean =
        manager.areNotificationsEnabled() && (
            Build.VERSION.SDK_INT < 33 ||
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
            )

    // channels

    private fun ensureGroup() {
        manager.createNotificationChannelGroup(NotificationChannelGroup(GROUP, context.getString(R.string.channel_group_bots)))
    }

    /** Creates or renames the bot's channel. Importance is only set at creation; afterwards it is the user's. */
    fun ensureChannel(botId: String, name: String) {
        ensureGroup()
        val ch = NotificationChannel(channelId(botId), name.ifEmpty { context.getString(R.string.channel_other) }, NotificationManager.IMPORTANCE_HIGH)
        ch.group = GROUP
        ch.setShowBadge(true)
        manager.createNotificationChannel(ch)
    }

    /** Matches the channels to the bot list: creates and renames, deletes the channels of bots that are gone. */
    fun syncChannels(bots: List<Bot>) {
        bots.forEach { ensureChannel(it.id, it.name) }
        val keep = bots.map { channelId(it.id) }.toSet()
        manager.notificationChannels
            .filter { it.id.startsWith(CHANNEL_PREFIX) && it.id !in keep }
            .forEach { manager.deleteNotificationChannel(it.id) }
        ShortcutManagerCompat.removeLongLivedShortcuts(
            context,
            ShortcutManagerCompat.getDynamicShortcuts(context).map { it.id }.filter { it.startsWith(CHANNEL_PREFIX) && it !in keep },
        )
    }

    /**
     * A bot known by a legacy integer id got its short id: create `bot-<new>`
     * with the settings the user gave `bot-<old>` (importance, sound,
     * vibration, lights, lock screen, badge), then delete the old channel.
     */
    fun moveChannel(old: String, new: String) {
        val from = manager.getNotificationChannel(channelId(old)) ?: return
        if (manager.getNotificationChannel(channelId(new)) == null) {
            ensureGroup()
            val ch = NotificationChannel(channelId(new), from.name, from.importance)
            ch.group = GROUP
            ch.description = from.description
            ch.setSound(from.sound, from.audioAttributes)
            ch.enableVibration(from.shouldVibrate())
            ch.vibrationPattern = from.vibrationPattern
            ch.enableLights(from.shouldShowLights())
            ch.lightColor = from.lightColor
            ch.lockscreenVisibility = from.lockscreenVisibility
            ch.setShowBadge(from.canShowBadge())
            manager.createNotificationChannel(ch)
        }
        deleteChannel(old)
    }

    fun deleteChannel(botId: String) {
        manager.deleteNotificationChannel(channelId(botId))
        ShortcutManagerCompat.removeLongLivedShortcuts(context, listOf(channelId(botId)))
    }

    // posting

    fun show(c: Content) {
        if (!canPost()) return
        ensureChannel(c.botId, c.botName)
        // The picture and the avatar download at the same time, each within the budget.
        val pictureTask = NotificationPlan.imageUrl(c.image)?.let { url ->
            FutureTask<Bitmap?> { picture(url, c.imageBudgetMs.coerceAtLeast(Deadline.MIN_SLICE_MS).toInt()) }.also {
                Thread(it, "honk-picture").apply { isDaemon = true }.start()
            }
        }
        val avatar = avatarBitmap(
            Avatar.parse(c.avatar),
            timeoutMs = minOf(5_000L, c.imageBudgetMs).coerceAtLeast(Deadline.MIN_SLICE_MS).toInt(),
            level = c.level,
            silenced = c.silenced,
        )
        val icon = avatar?.let(IconCompat::createWithBitmap)
        val bot = Person.Builder()
            .setName(c.botName)
            .setKey(channelId(c.botId))
            .setBot(true)
            .setIcon(icon)
            .build()
        val me = Person.Builder().setName(context.getString(R.string.me)).build()
        val text = SpannableStringBuilder().apply {
            if (c.title.isNotEmpty()) {
                append(c.title, StyleSpan(Typeface.BOLD), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                if (c.body.isNotEmpty()) append('\n')
            }
            append(c.body)
        }
        // With a picture the notification is a BigPictureStyle (the avatar becomes the large icon);
        // without, a MessagingStyle conversation.
        val picture = pictureTask?.let {
            try {
                it.get(c.imageBudgetMs + 1_000, TimeUnit.MILLISECONDS)
            } catch (e: Exception) {
                it.cancel(true)
                null
            }
        }
        val style: NotificationCompat.Style = if (picture != null) {
            NotificationCompat.BigPictureStyle().bigPicture(picture).bigLargeIcon(null as Bitmap?).setSummaryText(text)
        } else {
            NotificationCompat.MessagingStyle(me).addMessage(NotificationCompat.MessagingStyle.Message(text, c.date, bot))
        }
        pushShortcut(c.botId, c.botName, bot, icon)

        // passive and muted bots: no sound or heads-up, like iOS's passive level.
        val quiet = c.muted || c.level == "passive"
        val n = NotificationCompat.Builder(context, channelId(c.botId))
            .setSmallIcon(R.drawable.ic_notification)
            .setStyle(style)
            .setContentTitle(c.botName)
            .setContentText(text)
            .setWhen(c.date)
            .setShowWhen(true)
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setShortcutId(channelId(c.botId))
            .setLocusId(androidx.core.content.LocusIdCompat(channelId(c.botId)))
            .setGroup(if (c.group.isEmpty()) channelId(c.botId) else "${channelId(c.botId)}:${c.group}")
            .setSilent(quiet)
            .setPriority(if (quiet) NotificationCompat.PRIORITY_LOW else NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(tapIntent(c))
            .apply {
                if (picture != null) setLargeIcon(avatar)
                NotificationPlan.actions(c.copy, c.url).forEach { addAction(action(it, c)) }
            }
            .build()
        try {
            manager.notify(c.tag, NOTIFICATION_ID, n)
        } catch (e: SecurityException) {
            // POST_NOTIFICATIONS was revoked between canPost and notify.
        }
    }

    fun cancel(tags: List<String>) {
        tags.forEach { manager.cancel(it, NOTIFICATION_ID) }
    }

    /** Removes every notification of the app. */
    fun cancelAll() {
        manager.cancelAll()
    }

    /** `open=url` opens the link straight from the notification; otherwise the chat. */
    private fun tapIntent(c: Content): PendingIntent =
        when (val tap = NotificationPlan.tap(c.open, c.url, c.botId)) {
            is NotificationPlan.Tap.Url -> viewIntent(tap.url, c.messageId)
            is NotificationPlan.Tap.Chat -> openIntent(c.botId, c.messageId)
        }

    // An activity started by the notification itself: from a broadcast receiver Android 12+ would refuse it.
    private fun viewIntent(url: String, messageId: Long): PendingIntent =
        PendingIntent.getActivity(
            context,
            messageId.toInt() * 4 + 1,
            Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    private fun action(a: NotificationPlan.Action, c: Content): NotificationCompat.Action {
        val (label, pending) = when (a) {
            NotificationPlan.Action.COPY -> context.getString(R.string.action_copy) to receiverIntent(a, c, 2)
            NotificationPlan.Action.OPEN_URL -> context.getString(R.string.action_open_link) to viewIntent(c.url, c.messageId)
            NotificationPlan.Action.MARK_READ -> context.getString(R.string.action_mark_read) to receiverIntent(a, c, 3)
        }
        return NotificationCompat.Action.Builder(0, label, pending).build()
    }

    private fun receiverIntent(a: NotificationPlan.Action, c: Content, slot: Int): PendingIntent {
        val intent = Intent(context, NotificationActionReceiver::class.java)
            .setAction(a.id)
            .putExtra(NotificationActionReceiver.EXTRA_BOT_ID, c.botId)
            .putExtra(NotificationActionReceiver.EXTRA_MESSAGE_ID, c.messageId)
            .putExtra(NotificationActionReceiver.EXTRA_TAG, c.tag)
        return PendingIntent.getBroadcast(
            context,
            c.messageId.toInt() * 4 + slot,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun openIntent(botId: String, messageId: Long): PendingIntent {
        val intent = Intent(context, MainActivity::class.java)
            .setAction(MainActivity.ACTION_OPEN)
            .putExtra(MainActivity.EXTRA_BOT_ID, botId)
            .putExtra(MainActivity.EXTRA_MESSAGE_ID, messageId)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return PendingIntent.getActivity(
            context,
            messageId.toInt(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun pushShortcut(botId: String, name: String, person: Person, icon: IconCompat?) {
        val intent = Intent(context, MainActivity::class.java)
            .setAction(MainActivity.ACTION_OPEN)
            .putExtra(MainActivity.EXTRA_BOT_ID, botId)
        val shortcut = ShortcutInfoCompat.Builder(context, channelId(botId))
            .setShortLabel(name.ifEmpty { "Honk" })
            .setLongLived(true)
            .setPerson(person)
            .setIntent(intent)
            .setLocusId(androidx.core.content.LocusIdCompat(channelId(botId)))
            .apply { if (icon != null) setIcon(icon) }
            .build()
        runCatching { ShortcutManagerCompat.pushDynamicShortcut(context, shortcut) }
    }

    // avatars

    /**
     * The avatar as a bitmap: an https image (cached, [timeoutMs] in all, 2 MB at
     * most), a picked image kept on the phone, a procedural Flat/Plush Bloub
     * (with expression linked to [level] and [silenced]), or the preset icon on its colour.
     */
    fun avatarBitmap(
        avatar: Avatar,
        size: Int = 192,
        timeoutMs: Int = 5000,
        level: String = "",
        silenced: Boolean = false,
    ): Bitmap? {
        if (avatar is Avatar.Image) {
            image(avatar.url, timeoutMs = timeoutMs)?.let { return circle(it, size) }
        }
        if (avatar is Avatar.Local) {
            localAvatars(context).file(avatar.stringValue)?.let { BitmapFactory.decodeFile(it.path) }?.let { return circle(it, size) }
        }
        if (avatar is Avatar.Bloub) {
            return drawBloub(avatar, size, level, silenced)
        }
        val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = avatar.argb }
        canvas.drawCircle(size / 2f, size / 2f, size / 2f, paint)
        drawIcon(canvas, (avatar as? Avatar.Preset)?.icon ?: "bell", size)
        return bmp
    }

    /** Renders a Flat or original Plush Bloub avatar onto a circular [size]×[size] bitmap. */
    private fun drawBloub(avatar: Avatar.Bloub, size: Int, level: String, silenced: Boolean): Bitmap {
        val expr = Bloub.notificationExpression(avatar.expression, level, silenced)
        val frame = Bloub.sample(avatar.shape, avatar.color, expr, size.toDouble())
        val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val r = size / 2f
        val clipPath = Path().apply { addCircle(r, r, r, Path.Direction.CW) }
        canvas.clipPath(clipPath)
        val discPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = frame.palette.discArgb }
        canvas.drawCircle(r, r, r, discPaint)

        val plushBmp = if (avatar.style == BloubStyle.PLUSH) loadTintedPlush(avatar.shape, frame.color) else null
        if (plushBmp != null) {
            val imgPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
            canvas.drawBitmap(plushBmp, null, Rect(0, 0, size, size), imgPaint)
            plushBmp.recycle()
            drawPlushOverlay(canvas, size, frame)
        } else {
            drawFlatBloub(canvas, size, frame)
        }
        return bmp
    }

    private fun drawFlatBloub(canvas: Canvas, size: Int, frame: Bloub.Frame) {
        val spec = Bloub.bodyPath(frame.radii, size / 2.0, size / 2.0, frame.scale)
        val bodyPath = Path().apply {
            moveTo(spec.startX, spec.startY)
            for (s in spec.segments) cubicTo(s.c1x, s.c1y, s.c2x, s.c2y, s.x, s.y)
            close()
        }
        val bodyPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = frame.palette.bodyArgb }
        canvas.drawPath(bodyPath, bodyPaint)

        canvas.save()
        canvas.clipPath(bodyPath)
        val eyePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = frame.palette.eyeArgb }
        val m = Matrix()
        val rect = RectF()
        for (e in frame.eyes) {
            if (e.alpha <= 0.01) continue
            canvas.save()
            m.setValues(
                floatArrayOf(
                    e.a.toFloat(), e.c.toFloat(), e.tx.toFloat(),
                    e.b.toFloat(), e.d.toFloat(), e.ty.toFloat(),
                    0f, 0f, 1f,
                ),
            )
            canvas.concat(m)
            eyePaint.alpha = (e.alpha * 255).toInt().coerceIn(0, 255)
            val hw = maxOf(e.w.toFloat(), 0.01f) / 2f
            val hh = maxOf(e.h.toFloat(), 0.01f) / 2f
            val rad = minOf(hw, hh)
            rect.set(-hw, -hh, hw, hh)
            canvas.drawRoundRect(rect, rad, rad, eyePaint)
            canvas.restore()
        }
        canvas.restore()
        if (frame.sleepy) drawSleepZs(canvas, size, frame)
    }

    private fun drawSleepZs(canvas: Canvas, size: Int, frame: Bloub.Frame) {
        val half = size / 2.0
        val zPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        val zColor = if (frame.palette.luminance > 0.82) Color.WHITE else frame.palette.bodyArgb
        val zHalo = frame.palette.discArgb
        val zPath = Path()
        val zs = listOf(
            Triple(half + 0.56 * frame.scale, half - 0.72 * frame.scale, 0.15 * frame.scale to 0.92),
            Triple(half + 0.76 * frame.scale, half - 0.92 * frame.scale, 0.21 * frame.scale to 0.78),
        )
        for ((zx, zy, sa) in zs) {
            val (zSize, alpha) = sa
            val zr = (zSize / 2.0).toFloat()
            val lw = maxOf(1.3f, (zSize * 0.24).toFloat())
            zPath.reset()
            zPath.moveTo(zx.toFloat() - zr, zy.toFloat() - zr)
            zPath.lineTo(zx.toFloat() + zr, zy.toFloat() - zr)
            zPath.lineTo(zx.toFloat() - zr, zy.toFloat() + zr)
            zPath.lineTo(zx.toFloat() + zr, zy.toFloat() + zr)
            zPaint.color = zHalo
            zPaint.strokeWidth = lw * 1.85f
            zPaint.alpha = (alpha * 0.85 * 255).toInt().coerceIn(0, 255)
            canvas.drawPath(zPath, zPaint)
            zPaint.color = zColor
            zPaint.strokeWidth = lw
            zPaint.alpha = (alpha * 255).toInt().coerceIn(0, 255)
            canvas.drawPath(zPath, zPaint)
        }
    }

    private fun drawPlushOverlay(canvas: Canvas, size: Int, frame: Bloub.Frame) {
        val lum = frame.palette.luminance
        val m = Matrix()
        if (frame.sleepy) {
            val stitchPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                color = if (lum < 0.24) 0xFFF4F0E8.toInt() else 0xFF1C1A1D.toInt()
                strokeCap = Paint.Cap.ROUND
            }
            val arc = Path()
            for (e in frame.eyes) {
                if (e.alpha <= 0.01) continue
                canvas.save()
                m.setValues(
                    floatArrayOf(
                        e.a.toFloat(), e.c.toFloat(), e.tx.toFloat(),
                        e.b.toFloat(), e.d.toFloat(), e.ty.toFloat(),
                        0f, 0f, 1f,
                    ),
                )
                canvas.concat(m)
                val hw = maxOf(e.w.toFloat(), 0.01f) * 0.72f
                stitchPaint.strokeWidth = maxOf(1.3f, e.w.toFloat() * 0.24f)
                stitchPaint.alpha = (e.alpha * 255).toInt().coerceIn(0, 255)
                arc.reset()
                arc.moveTo(-hw, 0f)
                arc.quadTo(0f, hw * 1.15f, hw, 0f)
                canvas.drawPath(arc, stitchPaint)
                canvas.restore()
            }
            drawSleepZs(canvas, size, frame)
        } else {
            val shadowOffY = maxOf(0.8f, size * 0.016f)
            val shadowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFF120C1C.toInt() }
            val eyePaint = Paint(Paint.ANTI_ALIAS_FLAG)
            val rect = RectF()
            val colors = if (lum > 0.82) {
                intArrayOf(0xFF3A3840.toInt(), 0xFF28262E.toInt(), 0xFF18171C.toInt())
            } else {
                intArrayOf(0xFFFFFFFF.toInt(), 0xFFFAF7F0.toInt(), 0xFFE2DBD0.toInt())
            }
            val stops = floatArrayOf(0f, 0.55f, 1f)

            for (e in frame.eyes) {
                if (e.alpha <= 0.01) continue
                val hw = maxOf(e.w.toFloat(), 0.01f) / 2f
                val hh = maxOf(e.h.toFloat(), 0.01f) / 2f
                val rad = minOf(hw, hh)

                // Soft 2-layer cast shadow onto fur.
                for (layer in listOf(
                    floatArrayOf(0.16f, 1.15f, 1.12f, 1.08f),
                    floatArrayOf(0.20f, 0.60f, 1.03f, 1.02f),
                )) {
                    val alphaK = layer[0]
                    val offK = layer[1]
                    val sW = layer[2]
                    val sH = layer[3]
                    canvas.save()
                    m.setValues(
                        floatArrayOf(
                            e.a.toFloat(), e.c.toFloat(), e.tx.toFloat(),
                            e.b.toFloat(), e.d.toFloat(), e.ty.toFloat() + shadowOffY * offK,
                            0f, 0f, 1f,
                        ),
                    )
                    canvas.concat(m)
                    shadowPaint.alpha = (e.alpha * alphaK * 255).toInt().coerceIn(0, 255)
                    val rw = hw * sW
                    val rh = hh * sH
                    rect.set(-rw, -rh, rw, rh)
                    canvas.drawRoundRect(rect, minOf(rw, rh), minOf(rw, rh), shadowPaint)
                    canvas.restore()
                }

                // Warm 3D felt pill eye.
                canvas.save()
                m.setValues(
                    floatArrayOf(
                        e.a.toFloat(), e.c.toFloat(), e.tx.toFloat(),
                        e.b.toFloat(), e.d.toFloat(), e.ty.toFloat(),
                        0f, 0f, 1f,
                    ),
                )
                canvas.concat(m)
                eyePaint.shader = LinearGradient(-hw, -hh, hw, hh, colors, stops, Shader.TileMode.CLAMP)
                eyePaint.alpha = (e.alpha * 255).toInt().coerceIn(0, 255)
                rect.set(-hw, -hh, hw, hh)
                canvas.drawRoundRect(rect, rad, rad, eyePaint)
                canvas.restore()
            }
        }
    }

    private fun loadTintedPlush(shape: String, hex: String): Bitmap? {
        val bytes = Bloub.plushResourceBytes(shape) ?: return null
        val opts = BitmapFactory.Options().apply {
            inPreferredConfig = Bitmap.Config.ARGB_8888
            inMutable = true
        }
        val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts) ?: return null
        val mutable = if (bmp.isMutable) {
            bmp
        } else {
            val copy = bmp.copy(Bitmap.Config.ARGB_8888, true)
            bmp.recycle()
            copy ?: return null
        }
        val w = mutable.width
        val h = mutable.height
        val pixels = IntArray(w * h)
        mutable.getPixels(pixels, 0, w, 0, 0, w, h)
        Bloub.tintArgbPixels(pixels, hex)
        mutable.setPixels(pixels, 0, w, 0, 0, w, h)
        return mutable
    }

    /** The preset icon as the app's `Glyph` draws it: 24-unit grid at half the size, stroke 1.8, round caps and joins, white. */
    private fun drawIcon(canvas: Canvas, icon: String, size: Int) {
        val d = AvatarIcons.PATHS[icon] ?: AvatarIcons.PATHS.getValue("bell")
        val path = Path()
        for (op in SvgPath.parse(d)) {
            when (op) {
                is SvgPath.Op.MoveTo -> path.moveTo(op.x, op.y)
                is SvgPath.Op.LineTo -> path.lineTo(op.x, op.y)
                is SvgPath.Op.CubicTo -> path.cubicTo(op.x1, op.y1, op.x2, op.y2, op.x, op.y)
                SvgPath.Op.Close -> path.close()
            }
        }
        val scale = size * ICON_SCALE / 24f
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            color = Color.WHITE
            strokeWidth = 1.8f
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        canvas.save()
        canvas.translate(size / 2f - 12 * scale, size / 2f - 12 * scale)
        canvas.scale(scale, scale)
        canvas.drawPath(path, paint)
        canvas.restore()
    }


    /** The message's picture for the notification: https, 5 MB at most, [timeoutMs] in all, scaled down to 1024 px. */
    private fun picture(url: String, timeoutMs: Int = NotificationPlan.IMAGE_TIMEOUT_MS): Bitmap? =
        image(url, NotificationPlan.MAX_IMAGE_BYTES, minOf(timeoutMs, NotificationPlan.IMAGE_TIMEOUT_MS), 1024)

    private fun image(url: String, maxBytes: Int = MAX_IMAGE, timeoutMs: Int = 5000, maxSide: Int = 0): Bitmap? {
        val dir = File(context.cacheDir, "avatars").apply { mkdirs() }
        val name = MessageDigest.getInstance("SHA-256").digest(url.toByteArray()).joinToString("") { "%02x".format(it) }
        val file = File(dir, name)
        if (!file.exists()) {
            // timeoutMs bounds the whole download, not only the gaps between reads; the size is checked
            // from Content-Length first and again while streaming.
            val deadline = Deadline(timeoutMs.toLong())
            val bytes = runCatching {
                val conn = URL(url).openConnection() as HttpURLConnection
                conn.connectTimeout = timeoutMs
                conn.readTimeout = timeoutMs
                try {
                    if (conn.responseCode != 200 || conn.contentLengthLong > maxBytes) return null
                    conn.inputStream.use { BoundedRead.read(it, maxBytes, deadline) }
                } finally {
                    conn.disconnect()
                }
            }.getOrNull() ?: return null
            file.writeBytes(bytes)
        }
        if (maxSide <= 0) return BitmapFactory.decodeFile(file.path)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxSide) sample *= 2
        return BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })
    }

    private fun circle(src: Bitmap, size: Int): Bitmap {
        val out = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        canvas.drawCircle(size / 2f, size / 2f, size / 2f, paint)
        paint.xfermode = android.graphics.PorterDuffXfermode(android.graphics.PorterDuff.Mode.SRC_IN)
        val side = minOf(src.width, src.height)
        val from = android.graphics.Rect((src.width - side) / 2, (src.height - side) / 2, (src.width + side) / 2, (src.height + side) / 2)
        canvas.drawBitmap(src, from, android.graphics.Rect(0, 0, size, size), paint)
        return out
    }

    companion object {
        const val GROUP = "bots"
        const val CHANNEL_PREFIX = "bot-"
        const val NOTIFICATION_ID = 1
        private const val MAX_IMAGE = 2 shl 20

        /** The icon's size as a share of the avatar's, as the app's `Glyph` (`iconScale`). */
        private const val ICON_SCALE = 0.5f

        /** Where picked avatar images are kept (not backed up, like the database). */
        fun localAvatars(context: Context) = LocalAvatars(File(context.noBackupFilesDir, "avatars"))

        fun channelId(botId: String) = "$CHANNEL_PREFIX$botId"

        /** The notification tag: `c<bot>:<collapse id>` when the message has one, else `m<message id>`. */
        fun tag(botId: String, messageId: Long, collapseId: String) = Banner.tag(botId, messageId, collapseId)
    }
}
