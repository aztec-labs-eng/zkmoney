/** A page on a desktop-mode iPad or on a Mac, for the tests of each bb.js start. */
import { vi } from "vitest"

/** Safari's Mac string, which an iPad in desktop mode sends too. */
export const MAC_SAFARI_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.4 Safari/605.1.15"

/** The iPhone settings bb.js 6.0.0 picks for an iPhone user agent (ZKM-1780). */
export const IPHONE_BB_SETTINGS = { memory: { maximum: 2 ** 14 }, srsSize: 2 ** 18 }

/** Puts the page on a device sending Safari's Mac string with these touch points: 5 an iPad, 0 a Mac. */
export function onMacUserAgent(maxTouchPoints: number) {
  vi.stubGlobal("navigator", { userAgent: MAC_SAFARI_UA, maxTouchPoints })
}

/** Undoes `onMacUserAgent`. */
export const offMacUserAgent = () => vi.unstubAllGlobals()
