/**
 * SecureClipboard wrapper routing: native present → native
 * helper; native missing → dev falls back to expo-clipboard, release throws
 * (never a plain cross-device write). Resolution is lazy + memoized, so each
 * case resets modules and re-imports (mirrors config.releaseMode.test).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { nativeHolder } = vi.hoisted(() => ({
  nativeHolder: {
    module: null as {
      setString: (v: string, localOnly: boolean, expirySeconds: number) => Promise<void>
    } | null,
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

    // secure defaults: local-only, 120s expiry
    expect(setString).toHaveBeenCalledWith("bearer-url", true, 120)
    expect(Clipboard.setStringAsync).not.toHaveBeenCalled()
  })

  it("forwards localOnly + duration overrides to the native helper", async () => {
    const setString = vi.fn().mockResolvedValue(undefined)
    nativeHolder.module = { setString }
    const { setSecureClipboardString } = await importHelper()

    await setSecureClipboardString("bearer-url", { localOnly: false, durationSeconds: 300 })

    expect(setString).toHaveBeenCalledWith("bearer-url", false, 300)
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
