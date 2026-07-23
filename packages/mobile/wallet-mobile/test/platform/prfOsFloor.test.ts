import { afterEach, describe, expect, it } from "vitest"
import { Platform } from "react-native"
import {
  MIN_IOS_MAJOR_FOR_PRF,
  MIN_IOS_MAJOR_FOR_SECURITY_KEY_PRF,
  MIN_IOS_MINOR_FOR_PRF,
  MIN_IOS_MINOR_FOR_SECURITY_KEY_PRF,
  assertPlatformPrfSupported,
  assertSecurityKeyPrfSupported,
  iosMajorVersion,
  iosVersionAtLeast,
  isPlatformPrfSupported,
  isSecurityKeyPrfSupported,
} from "../../src/platform/passkey/prfOsFloor"

// prfOsFloor reads Platform.OS / Platform.Version at call time from the shared
// react-native shim. Mutate them per-case and restore the shim's defaults after
// each test so other files keep seeing a supported (iOS 18.4) device.
const ORIGINAL_OS = Platform.OS
const ORIGINAL_VERSION = (Platform as { Version?: unknown }).Version

function setPlatform(os: string, version: unknown): void {
  ;(Platform as { OS: string }).OS = os
  ;(Platform as { Version?: unknown }).Version = version
}

afterEach(() => {
  setPlatform(ORIGINAL_OS, ORIGINAL_VERSION)
})

describe("MIN_IOS_*_FOR_PRF", () => {
  it("is 18.4 — the platform-PRF floor", () => {
    expect(MIN_IOS_MAJOR_FOR_PRF).toBe(18)
    expect(MIN_IOS_MINOR_FOR_PRF).toBe(4)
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
  it("is true for iOS >= 18.4", () => {
    setPlatform("ios", "18.4")
    expect(isPlatformPrfSupported()).toBe(true)
    setPlatform("ios", "26.4")
    expect(isPlatformPrfSupported()).toBe(true)
  })

  it("is false below 18.4 (incl. the divergent 18.0–18.3 range)", () => {
    setPlatform("ios", "18.3")
    expect(isPlatformPrfSupported()).toBe(false)
    setPlatform("ios", "18.0")
    expect(isPlatformPrfSupported()).toBe(false)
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
  it("throws below 18.4, naming both the floor and the actual version", () => {
    setPlatform("ios", "18.3")
    expect(() => assertPlatformPrfSupported()).toThrow(/18\.4/)
    expect(() => assertPlatformPrfSupported()).toThrow(/18\.3/)
    setPlatform("ios", "17.5")
    expect(() => assertPlatformPrfSupported()).toThrow(/18\.4/)
    expect(() => assertPlatformPrfSupported()).toThrow(/17\.5/)
  })

  it("does not throw on iOS >= 18.4", () => {
    setPlatform("ios", "18.4")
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

describe("MIN_IOS_*_FOR_SECURITY_KEY_PRF", () => {
  it("is the 26.4 security-key floor", () => {
    expect(MIN_IOS_MAJOR_FOR_SECURITY_KEY_PRF).toBe(26)
    expect(MIN_IOS_MINOR_FOR_SECURITY_KEY_PRF).toBe(4)
  })
})

describe("iosVersionAtLeast", () => {
  it("is true at or above the target major.minor", () => {
    setPlatform("ios", "26.4")
    expect(iosVersionAtLeast(26, 4)).toBe(true)
    setPlatform("ios", "26.5")
    expect(iosVersionAtLeast(26, 4)).toBe(true)
    setPlatform("ios", "27.0")
    expect(iosVersionAtLeast(26, 4)).toBe(true)
  })

  it("is false below the target major.minor", () => {
    setPlatform("ios", "26.0.1")
    expect(iosVersionAtLeast(26, 4)).toBe(false)
    setPlatform("ios", "26.3")
    expect(iosVersionAtLeast(26, 4)).toBe(false)
    setPlatform("ios", "18.0")
    expect(iosVersionAtLeast(26, 4)).toBe(false)
  })

  it("treats a missing minor as 0 (numeric or bare-major string)", () => {
    setPlatform("ios", 26) // numeric → 26.0 → below 26.4
    expect(iosVersionAtLeast(26, 4)).toBe(false)
    setPlatform("ios", "26")
    expect(iosVersionAtLeast(26, 4)).toBe(false)
    setPlatform("ios", 27) // numeric → 27.0 → above
    expect(iosVersionAtLeast(26, 4)).toBe(true)
  })

  it("tolerates build/beta noise on the minor segment", () => {
    setPlatform("ios", "26.4 (23A340)")
    expect(iosVersionAtLeast(26, 4)).toBe(true)
    setPlatform("ios", "26.4 beta")
    expect(iosVersionAtLeast(26, 4)).toBe(true)
  })

  it("is permissive (true) when the version is unknown or off-iOS", () => {
    setPlatform("ios", undefined)
    expect(iosVersionAtLeast(26, 4)).toBe(true)
    setPlatform("android", "16")
    expect(iosVersionAtLeast(26, 4)).toBe(true)
  })
})

describe("isSecurityKeyPrfSupported", () => {
  it("is true for iOS >= 26.4, false below", () => {
    setPlatform("ios", "26.4")
    expect(isSecurityKeyPrfSupported()).toBe(true)
    setPlatform("ios", "26.0.1")
    expect(isSecurityKeyPrfSupported()).toBe(false)
    setPlatform("ios", "18.0")
    expect(isSecurityKeyPrfSupported()).toBe(false)
  })
})

describe("assertSecurityKeyPrfSupported", () => {
  it("throws below 26.4, naming both the floor and the actual version", () => {
    setPlatform("ios", "26.0.1")
    expect(() => assertSecurityKeyPrfSupported()).toThrow(/26\.4/)
    expect(() => assertSecurityKeyPrfSupported()).toThrow(/26\.0/)
    setPlatform("ios", "26.3")
    expect(() => assertSecurityKeyPrfSupported()).toThrow(/26\.4/)
  })

  it("does not throw on iOS >= 26.4", () => {
    setPlatform("ios", "26.4")
    expect(() => assertSecurityKeyPrfSupported()).not.toThrow()
    setPlatform("ios", "26.5")
    expect(() => assertSecurityKeyPrfSupported()).not.toThrow()
  })

  it("does not throw when unknown or off-iOS (native #available is the backstop)", () => {
    setPlatform("ios", undefined)
    expect(() => assertSecurityKeyPrfSupported()).not.toThrow()
    setPlatform("android", "16")
    expect(() => assertSecurityKeyPrfSupported()).not.toThrow()
  })
})
