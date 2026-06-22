import { beforeEach, describe, expect, it, vi } from "vitest"

// Minimal Fr for the transitive mskPrf import — never exercised here.
vi.mock("@aztec/aztec.js/fields", () => {
  class Fr {
    static fromBufferReduce(_buf: Buffer | Uint8Array): Fr {
      return new Fr()
    }
  }
  return { Fr }
})

// PasskeyAPIMobile touches the native module only inside sign()/create(),
// which these tests stub out via guessPublicKeys.
vi.mock("react-native-passkey", () => ({ Passkey: {} }))

import { Platform } from "react-native"
import { PasskeyAPIMobile } from "../../src/platform/passkey/PasskeyAPIMobile"

const PUBKEY_A = "0x" + "aa".repeat(64)
const PUBKEY_B = "0x" + "bb".repeat(64)
const PRF = new Uint8Array(32).fill(1)

function assertionPair(publicKeys: string[], id = "cred-1") {
  return {
    signature: { raw: { id } },
    publicKeys,
    userHandle: "0xuser",
    prfOutputs: { first: PRF },
  }
}

describe("PasskeyAPIMobile.recoverWebauthnCredential — assertion count", () => {
  let api: PasskeyAPIMobile
  let guess: ReturnType<typeof vi.fn>

  beforeEach(() => {
    api = new PasskeyAPIMobile()
    guess = vi.fn()
    ;(api as unknown as { guessPublicKeys: typeof guess }).guessPublicKeys = guess
  })

  it("resolves with a SINGLE assertion when the expected pubkey matches a candidate", async () => {
    guess.mockResolvedValueOnce(assertionPair([PUBKEY_A, PUBKEY_B]))

    // Uppercase, no 0x — exercises normalization across storage formats.
    const result = await api.recoverWebauthnCredential("cred-1", "AA".repeat(64))

    expect(guess).toHaveBeenCalledTimes(1)
    expect(guess).toHaveBeenCalledWith("cred-1", true, "platform") // MSK PRF evaluated, platform dispatch
    expect(result.publicKey).toBe(PUBKEY_A)
    expect(result.id).toBe("cred-1")
    expect(result.prfOutputs?.first).toBe(PRF)
  })

  it("falls back to two-assertion intersection when the expected pubkey matches neither candidate", async () => {
    guess
      .mockResolvedValueOnce(assertionPair([PUBKEY_A, PUBKEY_B]))
      .mockResolvedValueOnce(assertionPair([PUBKEY_B, "0x" + "cc".repeat(64)]))

    const result = await api.recoverWebauthnCredential("cred-1", "0x" + "dd".repeat(64))

    expect(guess).toHaveBeenCalledTimes(2)
    expect(result.publicKey).toBe(PUBKEY_B)
  })

  it("uses two assertions when no expected pubkey is provided, constraining the second to the surfaced credential", async () => {
    guess
      .mockResolvedValueOnce(assertionPair([PUBKEY_A, PUBKEY_B]))
      .mockResolvedValueOnce(assertionPair([PUBKEY_B]))

    const result = await api.recoverWebauthnCredential()

    expect(guess).toHaveBeenCalledTimes(2)
    expect(guess).toHaveBeenNthCalledWith(1, undefined, true, "platform")
    expect(guess).toHaveBeenNthCalledWith(2, "cred-1", true, "platform")
    expect(result.publicKey).toBe(PUBKEY_B)
    expect(result.id).toBe("cred-1")
  })

  it("'security-key' recover (iOS 26.4) dispatches getSecurityKey via guessPublicKeys", async () => {
    const original = (Platform as { Version?: unknown }).Version
    ;(Platform as { OS: string }).OS = "ios"
    ;(Platform as { Version?: unknown }).Version = "26.4"
    try {
      guess.mockResolvedValueOnce(assertionPair([PUBKEY_A, PUBKEY_B]))
      await api.recoverWebauthnCredential("cred-1", "aa".repeat(64), "security-key")
      expect(guess).toHaveBeenCalledWith("cred-1", true, "security-key")
    } finally {
      ;(Platform as { Version?: unknown }).Version = original
    }
  })

  it("fresh-discovery recover (no credentialId, iOS 26.4) dispatches COMBINED and threads the detected class (U4)", async () => {
    const original = (Platform as { Version?: unknown }).Version
    ;(Platform as { OS: string }).OS = "ios"
    ;(Platform as { Version?: unknown }).Version = "26.4"
    try {
      guess
        .mockResolvedValueOnce({ ...assertionPair([PUBKEY_A, PUBKEY_B]), authenticatorType: "security-key" })
        .mockResolvedValueOnce({ ...assertionPair([PUBKEY_B]), authenticatorType: "security-key" })

      const result = await api.recoverWebauthnCredential(undefined, undefined, "combined")

      // Discovery dispatches the COMBINED controller (not forced platform/security-key).
      expect(guess).toHaveBeenNthCalledWith(1, undefined, true, "combined")
      // The detected class flows out for the caller's no-anchor / signer decision.
      expect(result.authenticatorType).toBe("security-key")
    } finally {
      ;(Platform as { Version?: unknown }).Version = original
    }
  })

  it("security-key recover below iOS 26.4 throws the 26.4 floor BEFORE any assertion", async () => {
    const original = (Platform as { Version?: unknown }).Version
    ;(Platform as { OS: string }).OS = "ios"
    ;(Platform as { Version?: unknown }).Version = "18.0"
    try {
      await expect(api.recoverWebauthnCredential("cred-1", undefined, "security-key")).rejects.toThrow(
        /26\.4/,
      )
      expect(guess).not.toHaveBeenCalled()
    } finally {
      ;(Platform as { Version?: unknown }).Version = original
    }
  })
})
