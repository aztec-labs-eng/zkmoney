import { vi } from "vitest"

export const MAC_SAFARI_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.4 Safari/605.1.15"

export const IPHONE_BB_SETTINGS = { memory: { maximum: 2 ** 14 }, srsSize: 2 ** 18 }

export function onMacUserAgent(maxTouchPoints: number) {
  vi.stubGlobal("navigator", { userAgent: MAC_SAFARI_UA, maxTouchPoints })
}

export const offMacUserAgent = () => vi.unstubAllGlobals()
