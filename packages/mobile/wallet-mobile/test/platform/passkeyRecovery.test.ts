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
    expect(guess).toHaveBeenCalledWith("cred-1", true) // MSK PRF evaluated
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
    expect(guess).toHaveBeenNthCalledWith(1, undefined, true)
    expect(guess).toHaveBeenNthCalledWith(2, "cred-1", true)
    expect(result.publicKey).toBe(PUBKEY_B)
    expect(result.id).toBe("cred-1")
  })
})
