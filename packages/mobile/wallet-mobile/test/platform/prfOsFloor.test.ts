import { afterEach, describe, expect, it } from "vitest"
import { Platform } from "react-native"
import {
  MIN_IOS_MAJOR_FOR_PRF,
  assertPlatformPrfSupported,
  iosMajorVersion,
  isPlatformPrfSupported,
} from "../../src/platform/passkey/prfOsFloor"

// prfOsFloor reads Platform.OS / Platform.Version at call time from the shared
// react-native shim. Mutate them per-case and restore the shim's defaults after
// each test so other files keep seeing a supported (iOS 18) device.
const ORIGINAL_OS = Platform.OS
const ORIGINAL_VERSION = (Platform as { Version?: unknown }).Version

function setPlatform(os: string, version: unknown): void {
  ;(Platform as { OS: string }).OS = os
  ;(Platform as { Version?: unknown }).Version = version
}

afterEach(() => {
  setPlatform(ORIGINAL_OS, ORIGINAL_VERSION)
})

describe("MIN_IOS_MAJOR_FOR_PRF", () => {
  it("is 18 — the platform-PRF floor", () => {
    expect(MIN_IOS_MAJOR_FOR_PRF).toBe(18)
  })
})

describe("iosMajorVersion", () => {
  it("parses the major from an iOS version string", () => {
    setPlatform("ios", "18.0")
    expect(iosMajorVersion()).toBe(18)
    setPlatform("ios", "17.5.1")
    expect(iosMajorVersion()).toBe(17)
    setPlatform("ios", "26.4")
    expect(iosMajorVersion()).toBe(26)
  })

  it("accepts a numeric version", () => {
    setPlatform("ios", 18)
    expect(iosMajorVersion()).toBe(18)
  })

  it("parses the leading major from beta / build-suffixed strings", () => {
    // parseInt stops at the first non-digit, so trailing beta/build noise is
    // harmless: the major is still read correctly.
    setPlatform("ios", "18.0 beta")
    expect(iosMajorVersion()).toBe(18)
    setPlatform("ios", "17.6 (21G93)")
    expect(iosMajorVersion()).toBe(17)
  })

  it("is undefined off iOS", () => {
    setPlatform("android", "14")
    expect(iosMajorVersion()).toBeUndefined()
  })

  it("is undefined for an unparseable version", () => {
    setPlatform("ios", undefined)
    expect(iosMajorVersion()).toBeUndefined()
    setPlatform("ios", "unknown")
    expect(iosMajorVersion()).toBeUndefined()
  })
})

describe("isPlatformPrfSupported", () => {
  it("is true for iOS >= 18", () => {
    setPlatform("ios", "18.0")
    expect(isPlatformPrfSupported()).toBe(true)
    setPlatform("ios", "26.4")
    expect(isPlatformPrfSupported()).toBe(true)
  })

  it("is false for iOS < 18 (incl. the app's 15.1 minimum)", () => {
    setPlatform("ios", "17.5")
    expect(isPlatformPrfSupported()).toBe(false)
    setPlatform("ios", "15.1")
    expect(isPlatformPrfSupported()).toBe(false)
  })

  it("is true (permissive) when the version is unknown or off-iOS", () => {
    setPlatform("ios", undefined)
    expect(isPlatformPrfSupported()).toBe(true)
    setPlatform("android", "14")
    expect(isPlatformPrfSupported()).toBe(true)
  })
})

describe("assertPlatformPrfSupported", () => {
  it("throws on iOS < 18, naming both the floor and the actual version", () => {
    setPlatform("ios", "17.5")
    expect(() => assertPlatformPrfSupported()).toThrow(/iOS 18/)
    expect(() => assertPlatformPrfSupported()).toThrow(/iOS 17/)
  })

  it("does not throw on iOS >= 18", () => {
    setPlatform("ios", "18.0")
    expect(() => assertPlatformPrfSupported()).not.toThrow()
    setPlatform("ios", "26.4")
    expect(() => assertPlatformPrfSupported()).not.toThrow()
  })

  it("does not throw when the version is unknown (the absent-PRF check is the backstop)", () => {
    setPlatform("ios", undefined)
    expect(() => assertPlatformPrfSupported()).not.toThrow()
    setPlatform("android", "14")
    expect(() => assertPlatformPrfSupported()).not.toThrow()
  })
})
