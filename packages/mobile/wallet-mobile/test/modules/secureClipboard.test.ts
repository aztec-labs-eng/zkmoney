/**
 * SecureClipboard wrapper — the fail-closed routing that keeps bearer values
 * (paylink claim URLs, one-time L1 receive addresses) off the plain,
 * cross-device-syncing pasteboard. See ULT-93 / #475.
 *
 * The native write itself (UIPasteboard `localOnly` + `expirationDate`) is
 * exercised on-device; here we pin the JS decision only: native present → the
 * native helper; native missing → dev degrades to expo-clipboard, release
 * throws rather than ever performing a plain `Clipboard.setStringAsync` write.
 *
 * Resolution is lazy + memoized, so each case `vi.resetModules()` and
 * re-imports to get a fresh, unresolved module (mirrors config.releaseMode.test).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { nativeHolder } = vi.hoisted(() => ({
  nativeHolder: {
    module: null as { setString: (v: string) => Promise<void> } | null,
    throws: false,
  },
}))

vi.mock("expo", () => ({
  requireNativeModule: (name: string) => {
    if (nativeHolder.throws) throw new Error(`no native module ${name}`)
    return nativeHolder.module
  },
}))

vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn().mockResolvedValue(true) }))

import * as Clipboard from "expo-clipboard"

function setDev(value: boolean): void {
  ;(globalThis as Record<string, unknown>).__DEV__ = value
}

async function importHelper(): Promise<typeof import("../../modules/secure-clipboard")> {
  return import("../../modules/secure-clipboard")
}

describe("setSecureClipboardString", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    nativeHolder.module = null
    nativeHolder.throws = false
  })

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__DEV__
  })

  it("routes through the native secure helper when it is available", async () => {
    const setString = vi.fn().mockResolvedValue(undefined)
    nativeHolder.module = { setString }
    const { setSecureClipboardString } = await importHelper()

    await setSecureClipboardString("bearer-url")

    expect(setString).toHaveBeenCalledWith("bearer-url")
    expect(Clipboard.setStringAsync).not.toHaveBeenCalled()
  })

  it("falls back to expo-clipboard in dev when the native module is missing", async () => {
    nativeHolder.throws = true
    setDev(true)
    const { setSecureClipboardString } = await importHelper()

    await setSecureClipboardString("bearer-url")

    expect(Clipboard.setStringAsync).toHaveBeenCalledWith("bearer-url")
  })

  it("fails closed (throws, no plain write) on a release build when the native module is missing", async () => {
    nativeHolder.throws = true
    setDev(false)
    const { setSecureClipboardString } = await importHelper()

    await expect(setSecureClipboardString("bearer-url")).rejects.toThrow(/unavailable/)
    expect(Clipboard.setStringAsync).not.toHaveBeenCalled()
  })
})
