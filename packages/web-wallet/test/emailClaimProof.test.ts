/**
 * `obtainEmailClaimProof` over the real zkJWT service, storage, encryption adapter, WebCrypto
 * provider and localStorage adapter. Google, the JWT parse and the circuit are mocked; a fixed
 * derived key stands in for the passkey ceremony.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  prove: vi.fn(),
  assertEmail: vi.fn(),
  prepareJwt: vi.fn(),
}))
vi.mock("../src/features/paylink/googleAuth", () => ({ signInWithGoogleIdToken: mocks.login }))
vi.mock("../src/features/paylink/zkJwtProver", () => ({
  WebZkJwtProver: class {
    prove = mocks.prove
  },
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ googleClientId: "google-client" }) }))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getDerivedKey: async () => new Uint8Array(32).fill(7) }),
}))
vi.mock("@obsidion/sdk", () => ({
  assertJwtEmailMatchesCommitment: mocks.assertEmail,
  PaylinkService: { computeNonce: () => "nonce" },
  EmailMismatchError: class EmailMismatchError extends Error {},
  prepareJwtFromProvider: mocks.prepareJwt,
  PublicKeyRegistry: class {},
}))
// The barrel drags the whole library in; the claim path needs the zkJWT pieces, the encrypted
// adapter and the storage adapter's one constant.
vi.mock("@obsidion/front-core", async () => {
  const zkJwt = await import("../../front-core/dist/core/services/zkJwt/index.js")
  const encrypted = await import("../../front-core/dist/core/storages/EncryptedStorageAdapter.js")
  const constants = await import("../../front-core/dist/core/storages/storage-constants.js")
  return {
    ...zkJwt,
    EncryptedStorageAdapter: encrypted.EncryptedStorageAdapter,
    NETWORK_STORAGE_KEY: constants.NETWORK_STORAGE_KEY,
  }
})

const { EmailMismatchError } = await import("@obsidion/sdk")
const { obtainEmailClaimProof, resetEmailClaimServiceForTests } = await import(
  "../src/features/paylink/emailClaim"
)
const { MskWebCryptoProvider } = await import("../src/platform/storage/MskWebCryptoProvider")
const { webStorage } = await import("../src/platform/storage/WebStorageAdapter")

const field = (n: number) => "0x" + n.toString(16).padStart(64, "0")
const CALLER = "0x" + "11".repeat(32)
const COMMITMENT = "0x" + "22".repeat(32)
const PROOF_CACHE_KEY = "@obsidion/zkjwt/proof-cache"
const claimer = { toString: () => CALLER, toBigInt: () => BigInt(CALLER) }
const otherClaimer = { toString: () => field(9), toBigInt: () => 9n }
const lock = { paylinkType: "paylinkEmail", commitment: COMMITMENT, email: "alice@example.com" }

/** A prover result of production size, bound to the claimer and the link. */
const proverResult = (publicInputsOver: Partial<Record<0 | 2, string>> = {}) => {
  const publicInputs = [
    CALLER,
    field(2),
    COMMITMENT,
    field(4),
    field(Math.floor(Date.now() / 1000)),
    field(6),
    field(7),
  ]
  if (publicInputsOver[0]) publicInputs[0] = publicInputsOver[0]
  if (publicInputsOver[2]) publicInputs[2] = publicInputsOver[2]
  return {
    proof: Array.from({ length: 458 }, (_, i) => field(1000 + i)),
    vkey: Array.from({ length: 115 }, (_, i) => field(5000 + i)),
    publicInputs,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem("webwallet.storageId", "acct1")
  resetEmailClaimServiceForTests()
  mocks.login.mockResolvedValue("jwt")
  mocks.prove.mockImplementation(async () => proverResult())
  mocks.assertEmail.mockImplementation(() => {})
  mocks.prepareJwt.mockResolvedValue({ input: {}, jwk_id: "0xJWK", email: "alice@example.com" })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("email claim proof acquisition", () => {
  it("serves the claim from the fresh bundle, then from the encrypted cache", async () => {
    const stages: string[] = []
    const proof = await obtainEmailClaimProof(claimer, lock, (s) => stages.push(s))
    expect(proof.public_inputs).toEqual(proverResult().publicInputs)
    expect(proof.proof).toHaveLength(458)
    expect(proof.email).toBe("alice@example.com")
    expect(proof.provider).toBe("google")
    expect(stages).toEqual(["signing-in", "proving-jwt"])
    expect(mocks.assertEmail).toHaveBeenCalledWith("jwt", "google", BigInt(COMMITMENT), lock.email)
    expect(mocks.prove).toHaveBeenCalledWith({}, CALLER)

    // Persisted under the account namespace as an AES-GCM envelope, never in the clear.
    const raw = localStorage.getItem(`obsidion.acct1.${PROOF_CACHE_KEY}`)
    expect(raw).toMatch(/^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/)
    expect(raw).not.toContain("alice")
    expect(raw).not.toContain(CALLER.slice(2))

    const reused = await obtainEmailClaimProof(claimer, lock)
    expect(reused.proof).toEqual(proof.proof)
    expect(mocks.login).toHaveBeenCalledOnce()
    expect(mocks.prove).toHaveBeenCalledOnce()
  })

  it("does not reuse the cached proof for another claiming address", async () => {
    await obtainEmailClaimProof(claimer, lock)
    await obtainEmailClaimProof(otherClaimer, lock).catch(() => {})
    expect(mocks.login).toHaveBeenCalledTimes(2)
  })

  // The reported failure: the proof landed, the read back missed, and the miss was reported as the
  // wrong Google account. The claim now keeps the bundle it just made.
  it("a cache the claim cannot read back still gets the fresh proof, not a mismatch", async () => {
    const decrypt = vi
      .spyOn(MskWebCryptoProvider.prototype, "decrypt")
      .mockRejectedValue(new Error("cannot decrypt"))
    const proof = await obtainEmailClaimProof(claimer, lock)
    expect(proof.public_inputs[2]).toBe(COMMITMENT)
    expect(mocks.login).toHaveBeenCalledOnce()
    expect(mocks.prove).toHaveBeenCalledOnce()

    // The write itself was fine: once the store reads again, the proof is reused.
    decrypt.mockRestore()
    await obtainEmailClaimProof(claimer, lock)
    expect(mocks.login).toHaveBeenCalledOnce()
  })

  it("a cache write the store refuses still gets the fresh proof", async () => {
    const setItem = webStorage.setItem.bind(webStorage)
    vi.spyOn(webStorage, "setItem").mockImplementation(async (key, value) => {
      if (key === PROOF_CACHE_KEY) throw new DOMException("quota", "QuotaExceededError")
      await setItem(key, value)
    })
    const proof = await obtainEmailClaimProof(claimer, lock)
    expect(proof.public_inputs).toEqual(proverResult().publicInputs)
    expect(localStorage.getItem(`obsidion.acct1.${PROOF_CACHE_KEY}`)).toBeNull()

    // Nothing cached, so the next claim signs in again — and still never sees a mismatch.
    await obtainEmailClaimProof(claimer, lock)
    expect(mocks.login).toHaveBeenCalledTimes(2)
  })

  it("rejects the wrong Google account before proving", async () => {
    mocks.assertEmail.mockImplementation(() => {
      throw new EmailMismatchError()
    })
    await expect(obtainEmailClaimProof(claimer, lock)).rejects.toBeInstanceOf(EmailMismatchError)
    expect(mocks.prove).not.toHaveBeenCalled()
  })

  it("a proof that disagrees with the link past the guard is a prover fault, not the account", async () => {
    mocks.prove.mockResolvedValueOnce(proverResult({ 2: field(3) }))
    const failure = await obtainEmailClaimProof(claimer, lock).catch((e: unknown) => e)
    expect(failure).toBeInstanceOf(Error)
    expect(failure).not.toBeInstanceOf(EmailMismatchError)
    expect((failure as Error).message).toMatch(/does not bind to this link/)

    mocks.prove.mockResolvedValueOnce(proverResult({ 0: field(9) }))
    await expect(obtainEmailClaimProof(claimer, lock)).rejects.toThrow(/claiming account/)
  })

  it("propagates sign-in and prover failures as themselves", async () => {
    mocks.login.mockRejectedValueOnce(new Error("Popup closed"))
    await expect(obtainEmailClaimProof(claimer, lock)).rejects.toThrow("Popup closed")
    mocks.prove.mockRejectedValueOnce(new Error("Prover failed"))
    await expect(obtainEmailClaimProof(claimer, lock)).rejects.toThrow("Prover failed")
    expect(mocks.login).toHaveBeenCalledTimes(2)
  })
})
