package io.github.designer9999.landrop

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SystemBarsTest {
    @Test
    fun onlySixDigitHexColoursAreAccepted() {
        assertEquals(0xFF141218.toInt(), parseOpaqueHexColor("#141218"))
        assertEquals(0xFFFEF7FF.toInt(), parseOpaqueHexColor("#FEF7ff"))
        assertEquals(0xFF000000.toInt(), parseOpaqueHexColor("#000000"))
        assertEquals(-1, parseOpaqueHexColor("#ffffff"))
        for (rejected in listOf(null, "", "#fff", "141218", "#1412188", "#14121", "#14121g", "#+14121", "rgb(1,2,3)")) {
            assertNull(rejected, parseOpaqueHexColor(rejected))
        }
    }

    @Test
    fun luminanceSpansBlackToWhite() {
        assertEquals(0.0, relativeLuminance(0xFF000000.toInt()), 1e-9)
        assertEquals(1.0, relativeLuminance(0xFFFFFFFF.toInt()), 1e-9)
        assertEquals(0.2126, relativeLuminance(0xFFFF0000.toInt()), 1e-4)
        // Alpha does not take part.
        assertEquals(relativeLuminance(0xFF336699.toInt()), relativeLuminance(0x00336699), 0.0)
    }

    @Test
    fun barIconsContrastWithTheThemeSurface() {
        // The default dark and light surfaces painted by the web layer.
        assertTrue(needsLightIcons(0xFF141218.toInt()))
        assertFalse(needsLightIcons(0xFFFEF7FF.toInt()))
        assertTrue(needsLightIcons(0xFF000000.toInt()))
        assertFalse(needsLightIcons(0xFFFFFFFF.toInt()))
        // Mid grey: black icons have the higher contrast (5.3:1 against 4.0:1).
        assertFalse(needsLightIcons(0xFF808080.toInt()))
        // A saturated dark seed colour still needs light icons.
        assertTrue(needsLightIcons(0xFF3700B3.toInt()))
    }
}
