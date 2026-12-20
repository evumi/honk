package dev.evumi.honk.core

import java.io.File
import kotlin.math.abs
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

// Mirrors ios/HonkKit/Tests/HonkKitTests/BloubTests.swift and app/src/bloub.test.ts.
class BloubTest {
    private val vectors = Json.parseToJsonElement(
        File(System.getProperty("honk.bloub.vector") ?: error("honk.bloub.vector is not set")).readText(),
    ).jsonObject

    @Test fun parsesFlatAndPlushBloubAvatars() {
        assertEquals(
            Avatar.Bloub("ghost", "#6741d9", "curious", BloubStyle.FLAT),
            Avatar.parse("bloub:ghost:#6741d9:curious"),
        )
        assertEquals("bloub:ghost:#6741d9:curious", Avatar.parse("bloub:ghost:#6741d9:curious").stringValue)
        assertEquals(
            Avatar.Bloub("octopus", "#0a6ed1", "happy", BloubStyle.PLUSH),
            Avatar.parse("bloub:octopus:#0a6ed1:happy:plush"),
        )
        assertEquals("bloub:octopus:#0a6ed1:happy:plush", Avatar.parse("bloub:octopus:#0a6ed1:happy:plush").stringValue)
        assertEquals(
            Avatar.Bloub("cloud", "#1a9e6e", "wary", BloubStyle.FLAT),
            Avatar.parse("bloub:cloud:#1a9e6e:wary:flat"),
        )
        assertEquals(
            Avatar.Bloub("ghost", "#e5484d", "happy", BloubStyle.PLUSH),
            Avatar.parse("bloub:unknown:#e5484d:happy:plush"),
        )
        assertEquals(
            Avatar.Bloub("triangle", "#f08a24", "curious", BloubStyle.FLAT),
            Avatar.parse("bloub:triangle:#f08a24:nope"),
        )
        assertEquals(Avatar.DEFAULT, Avatar.parse("bloub:ghost:nothex:curious"))
        assertEquals(Avatar.DEFAULT, Avatar.parse("bloub:ghost:#6741d9:curious:glossy"))
    }

    @Test fun matchesSharedGeometryVectors() {
        for (el in vectors.getValue("cases").jsonArray) {
            val c = el.jsonObject
            val shape = c.getValue("shape").jsonPrimitive.content
            val expr = c.getValue("expression").jsonPrimitive.content
            val color = c.getValue("color").jsonPrimitive.content
            val size = c.getValue("size").jsonPrimitive.double
            val f = Bloub.sample(shape, color, expr, size)

            assertEquals(c.getValue("discColor").jsonPrimitive.content, f.palette.discColor)
            assertEquals(c.getValue("eyeColor").jsonPrimitive.content, f.palette.eyeColor)

            val p0 = c.getValue("p0").jsonArray[0].jsonPrimitive.double
            val p16 = c.getValue("p16").jsonArray[1].jsonPrimitive.double
            val half = size / 2.0
            assertTrue(abs((half + f.radii[0] * f.scale) - p0) < 1e-3)
            assertTrue(abs((half + f.radii[16] * f.scale) - p16) < 1e-3)

            val path = Bloub.bodyPath(f.radii, half, half, f.scale)
            assertEquals(64, path.segments.size)

            val wantEyes = c.getValue("eyes").jsonArray
            assertEquals(wantEyes.size, f.eyes.size)
            for (i in wantEyes.indices) {
                val got = f.eyes[i]
                val want = wantEyes[i].jsonObject
                assertTrue(abs(got.a - want.getValue("a").jsonPrimitive.double) < 1e-3)
                assertTrue(abs(got.b - want.getValue("b").jsonPrimitive.double) < 1e-3)
                assertTrue(abs(got.c - want.getValue("c").jsonPrimitive.double) < 1e-3)
                assertTrue(abs(got.d - want.getValue("d").jsonPrimitive.double) < 1e-3)
                assertTrue(abs(got.tx - want.getValue("tx").jsonPrimitive.double) < 2e-2)
                assertTrue(abs(got.ty - want.getValue("ty").jsonPrimitive.double) < 2e-2)
                assertTrue(abs(got.w - want.getValue("w").jsonPrimitive.double) < 1e-2)
                assertTrue(abs(got.h - want.getValue("h").jsonPrimitive.double) < 1e-2)
            }
        }
    }

    @Test fun matchesSharedLinkageAndTintLUTVectors() {
        for (el in vectors.getValue("linkage").jsonArray) {
            val l = el.jsonObject
            assertEquals(
                l.getValue("expected").jsonPrimitive.content,
                Bloub.notificationExpression(
                    l.getValue("base").jsonPrimitive.content,
                    l.getValue("level").jsonPrimitive.content,
                    l.getValue("silenced").jsonPrimitive.boolean,
                ),
            )
        }
        for (el in vectors.getValue("tint").jsonArray) {
            val t = el.jsonObject
            val color = t.getValue("color").jsonPrimitive.content
            val gray = t.getValue("gray").jsonPrimitive.int
            val want = t.getValue("rgb").jsonArray.map { it.jsonPrimitive.int }.toIntArray()
            val lut = Bloub.tintLUT(color)
            val got = intArrayOf(lut[gray * 3], lut[gray * 3 + 1], lut[gray * 3 + 2])
            assertArrayEquals(want, got)

            val px = intArrayOf((0xFF shl 24) or (gray shl 16) or (gray shl 8) or gray)
            Bloub.tintArgbPixels(px, color)
            assertEquals((0xFF shl 24) or (want[0] shl 16) or (want[1] shl 8) or want[2], px[0])
        }
    }

    @Test fun bundlesAllTenPlushTextures() {
        val pngSig = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47)
        assertEquals(10, BloubData.PLUSH_SHAPES.size)
        for (shape in BloubData.PLUSH_SHAPES) {
            val bytes = Bloub.plushResourceBytes(shape)
            assertNotNull("missing plush resource for $shape", bytes)
            assertArrayEquals(pngSig, bytes!!.copyOfRange(0, 4))
            assertTrue(bytes.size > 5_000)
        }
    }
}
