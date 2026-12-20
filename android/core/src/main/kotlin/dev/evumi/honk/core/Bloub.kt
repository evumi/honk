package dev.evumi.honk.core

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Pure-Kotlin Flat and original Plush Bloub avatar geometry, velvet LUT
 * tinting, and notification expression linkage. Mirrors `app/src/bloub.ts`
 * and `ios/HonkKit/Sources/HonkKit/Bloub.swift`.
 */
object Bloub {
    const val DEFAULT_SHAPE = "ghost"
    const val DEFAULT_COLOR = "#6741d9"
    const val DEFAULT_EXPRESSION = "curious"
    const val SCALE_RATIO = 0.36

    data class Palette(
        val discColor: String,
        val eyeColor: String,
        val discArgb: Int,
        val eyeArgb: Int,
        val bodyArgb: Int,
        val luminance: Double,
    )

    data class ProjectedEye(
        val a: Double,
        val b: Double,
        val c: Double,
        val d: Double,
        val tx: Double,
        val ty: Double,
        val w: Double,
        val h: Double,
        val alpha: Double,
    )

    data class CubicSegment(
        val c1x: Float,
        val c1y: Float,
        val c2x: Float,
        val c2y: Float,
        val x: Float,
        val y: Float,
    )

    data class BodyPath(
        val startX: Float,
        val startY: Float,
        val segments: List<CubicSegment>,
    )

    data class Frame(
        val radii: DoubleArray,
        val scale: Double,
        val color: String,
        val palette: Palette,
        val sleepy: Boolean,
        val eyes: List<ProjectedEye>,
    )

    /** Resolves the effective expression for a notification from level & silence state. */
    fun notificationExpression(base: String, level: String, silenced: Boolean): String {
        if (level == "timeSensitive" && !silenced) return "surprised"
        if (silenced || level == "passive") return "sleepy"
        return if (base in BloubData.EXPRESSIONS) base else DEFAULT_EXPRESSION
    }

    /** Soft tinted circular disc & high-contrast eye colour for a body hex. */
    fun colors(bodyHex: String): Palette {
        val (r, g, b) = parseHex(bodyHex)
        val lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
        val bodyArgb = argb(r, g, b)
        if (lum > 0.82) {
            return Palette("#2c2c2e", "#1c1c1e", 0xFF2C2C2E.toInt(), 0xFF1C1C1E.toInt(), bodyArgb, lum)
        }
        val t = 0.14
        val dr = (255.0 + (r - 255) * t).roundToInt().coerceIn(0, 255)
        val dg = (255.0 + (g - 255) * t).roundToInt().coerceIn(0, 255)
        val db = (255.0 + (b - 255) * t).roundToInt().coerceIn(0, 255)
        val discHex = "#%02x%02x%02x".format(dr, dg, db)
        return Palette(discHex, "#ffffff", argb(dr, dg, db), 0xFFFFFFFF.toInt(), bodyArgb, lum)
    }

    /** 256-entry RGB velvet LUT matching the app's WGSL shader and iOS HonkKit. */
    fun tintLUT(bodyHex: String): IntArray {
        val (r, g, b) = parseHex(bodyHex)
        val targets = doubleArrayOf(srgbToLin(r / 255.0), srgbToLin(g / 255.0), srgbToLin(b / 255.0))
        val mid = srgbToLin(0.55)
        val lut = IntArray(768)
        for (i in 0 until 256) {
            val f = i / 255.0
            val shade = (srgbToLin(f) / mid).pow(0.6)
            val sheen = 0.08 * max(0.0, (f - 0.55) / 0.45).pow(2.0)
            for (ch in 0 until 3) {
                val n = min(1.0, targets[ch] * shade)
                val s = linToSrgb(n + (1.0 - n) * sheen)
                lut[i * 3 + ch] = (s * 255.0).roundToInt().coerceIn(0, 255)
            }
        }
        return lut
    }

    /** Tints straight-alpha ARGB_8888 pixels of a neutral grayscale plush image in place. */
    fun tintArgbPixels(pixels: IntArray, bodyHex: String) {
        val lut = tintLUT(bodyHex)
        for (i in pixels.indices) {
            val px = pixels[i]
            val a = (px ushr 24) and 0xFF
            if (a == 0) continue
            val g = (px ushr 16) and 0xFF
            val o = g * 3
            pixels[i] = (a shl 24) or (lut[o] shl 16) or (lut[o + 1] shl 8) or lut[o + 2]
        }
    }

    /** Loads a bundled 256×256 grayscale+alpha plush PNG resource from `:core`. */
    fun plushResourceBytes(shape: String): ByteArray? {
        if (shape !in BloubData.PLUSH_SHAPES) return null
        return Bloub::class.java.getResourceAsStream("/plush/$shape.png")?.use { it.readBytes() }
    }

    /** Computes the static geometry frame for a shape/colour/expression at `size` px. */
    fun sample(shape: String, color: String, expression: String, size: Double): Frame {
        val shapeKey = if (shape in BloubData.SHAPES) shape else DEFAULT_SHAPE
        val exprKey = if (expression in BloubData.EXPRESSIONS) expression else DEFAULT_EXPRESSION
        val radii = BloubData.RADII[shapeKey] ?: DoubleArray(64) { 1.0 }
        val face = BloubData.FACES.getValue(exprKey)
        val offset = BloubData.EYE_FIT["$shapeKey:$exprKey"] ?: (0.0 to 0.0)
        val scale = size * SCALE_RATIO
        val half = size / 2.0
        val palette = colors(color)
        val eyes = projectEyes(face, radii, scale, half, half, offset.first, offset.second)
        return Frame(radii, scale, color, palette, exprKey == "sleepy", eyes)
    }

    /** Builds closed Catmull-Rom cubic Bezier segments for `radii`. */
    fun bodyPath(radii: DoubleArray, centerX: Double, centerY: Double, scale: Double): BodyPath {
        val n = radii.size
        val xs = DoubleArray(n)
        val ys = DoubleArray(n)
        for (i in 0 until n) {
            val a = i.toDouble() / n * 2.0 * PI
            val r = radii[i]
            xs[i] = centerX + r * cos(a) * scale
            ys[i] = centerY + r * sin(a) * scale
        }
        val t = 1.0 / 6.0
        val segs = ArrayList<CubicSegment>(n)
        for (i in 0 until n) {
            val p0 = (i - 1 + n) % n
            val p1 = i
            val p2 = (i + 1) % n
            val p3 = (i + 2) % n
            segs.add(
                CubicSegment(
                    c1x = (xs[p1] + (xs[p2] - xs[p0]) * t).toFloat(),
                    c1y = (ys[p1] + (ys[p2] - ys[p0]) * t).toFloat(),
                    c2x = (xs[p2] - (xs[p3] - xs[p1]) * t).toFloat(),
                    c2y = (ys[p2] - (ys[p3] - ys[p1]) * t).toFloat(),
                    x = xs[p2].toFloat(),
                    y = ys[p2].toFloat(),
                ),
            )
        }
        return BodyPath(xs[0].toFloat(), ys[0].toFloat(), segs)
    }

    private data class RawEye(
        var x: Double,
        val y: Double,
        val a: Double,
        val b: Double,
        val c: Double,
        val d: Double,
        val depth: Double,
        val spec: BloubData.EyeSpec,
    )

    private fun projectEyes(
        face: BloubData.FaceSpec,
        radii: DoubleArray,
        scale: Double,
        centerX: Double,
        centerY: Double,
        offsetX: Double,
        offsetY: Double,
    ): List<ProjectedEye> {
        val tau = 2.0 * PI
        var fwd = doubleArrayOf(0.0, 0.0, 1.0)
        var right = doubleArrayOf(1.0, 0.0, 0.0)
        var down = doubleArrayOf(0.0, 1.0, 0.0)
        rotatePair(fwd, right, face.yaw * PI / 180.0).also { fwd = it.first; right = it.second }
        rotatePair(down, fwd, face.pitch * PI / 180.0).also { down = it.first; fwd = it.second }
        rotatePair(right, down, face.roll * PI / 180.0).also { right = it.first; down = it.second }

        val step = tau / radii.size
        val specs = arrayOf(face.left, face.right)
        val raw = ArrayList<RawEye>(2)
        var spanSum = 0.0

        for (idx in 0 until 2) {
            val side = if (idx == 0) -1.0 else 1.0
            val (pos, tangentX) = rotatePair(fwd, right, face.split * side * PI / 180.0)
            val spec = specs[idx]
            val tilt = spec.tilt * PI / 180.0
            val ct = cos(tilt)
            val st = sin(tilt)
            val a = tangentX[0] * ct + down[0] * st
            val b = tangentX[1] * ct + down[1] * st
            val c = -tangentX[0] * st + down[0] * ct
            val d = -tangentX[1] * st + down[1] * ct
            var ex = pos[0] * scale
            var ey = pos[1] * scale
            val ang = atan2(ey, ex)
            val fit = (radiusAtAngle(radii, ang - step) + 2.0 * radiusAtAngle(radii, ang) + radiusAtAngle(radii, ang + step)) / 4.0
            ex *= fit
            ey *= fit
            val shortSide = min(spec.w, spec.h)
            spanSum += abs(a) * (spec.w - shortSide) + abs(c) * (spec.h - shortSide) + shortSide * hypot(a, c)
            raw.add(RawEye(ex, ey, a, b, c, d, pos[2], spec))
        }

        val sepAlpha = eyeAlpha(min(raw[0].depth, raw[1].depth))
        val push = max(0.0, ((spanSum / 2.0 + 0.02) * scale - (raw[1].x - raw[0].x)) / 2.0) * sepAlpha
        raw[0].x -= push
        raw[1].x += push

        val out = ArrayList<ProjectedEye>(2)
        for (r in raw) {
            val alpha = eyeAlpha(r.depth)
            if (alpha <= 0.0) continue
            val open = 0.06 + 0.94 * r.spec.open.coerceIn(0.0, 1.0)
            out.add(
                ProjectedEye(
                    a = r.a,
                    b = r.b * open,
                    c = r.c,
                    d = r.d * open,
                    tx = centerX + r.x + offsetX * scale,
                    ty = centerY + r.y + offsetY * scale,
                    w = r.spec.w * scale,
                    h = r.spec.h * scale,
                    alpha = alpha,
                ),
            )
        }
        return out
    }

    private fun radiusAtAngle(radii: DoubleArray, angle: Double): Double {
        val n = radii.size
        val tau = 2.0 * PI
        var frac = (angle % tau) / tau
        if (frac < 0.0) frac += 1.0
        val pos = frac * n
        val i = floor(pos).toInt()
        val t = pos - i
        val a = radii[i % n]
        val b = radii[(i + 1) % n]
        return a + (b - a) * t
    }

    private fun rotatePair(u: DoubleArray, v: DoubleArray, rad: Double): Pair<DoubleArray, DoubleArray> {
        val c = cos(rad)
        val s = sin(rad)
        return doubleArrayOf(u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s) to
            doubleArrayOf(v[0] * c - u[0] * s, v[1] * c - u[1] * s, v[2] * c - u[2] * s)
    }

    private fun eyeAlpha(depth: Double): Double = ((depth - 0.02) / 0.1).coerceIn(0.0, 1.0)

    private fun srgbToLin(c: Double): Double = if (c <= 0.04045) c / 12.92 else ((c + 0.055) / 1.055).pow(2.4)

    private fun linToSrgb(c: Double): Double = if (c <= 0.0031308) c * 12.92 else 1.055 * max(c, 0.0).pow(1.0 / 2.4) - 0.055

    private fun parseHex(hex: String): Triple<Int, Int, Int> {
        val s = hex.removePrefix("#")
        val v = s.toLongOrNull(16) ?: 0L
        return Triple(((v ushr 16) and 0xFF).toInt(), ((v ushr 8) and 0xFF).toInt(), (v and 0xFF).toInt())
    }

    private fun argb(r: Int, g: Int, b: Int): Int = (0xFF shl 24) or (r shl 16) or (g shl 8) or b
}
