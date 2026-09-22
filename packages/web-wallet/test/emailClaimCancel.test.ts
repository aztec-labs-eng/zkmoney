import { afterEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({
  signIn: vi.fn(),
  matchProof: vi.fn(),
  proveInBackground: vi.fn(),
  getCachedZkProof: vi.fn(),
  assertEmail: vi.fn(),
}))
vi.mock("../src/features/paylink/googleAuth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/paylink/googleAuth")>()),
  signInWithGoogleIdToken: m.signIn,
}))
vi.mock("@obsidion/front-core", () => ({
  EncryptedStorageAdapter: class {},
  ZkJwtStorage: class {},
  ZkJwtService: class {
    matchProofForPaylink = m.matchProof
    proveInBackground = m.proveInBackground
    getCachedZkProof = m.getCachedZkProof
  },
  generateZkJwtProof: vi.fn(),
}))
vi.mock("@obsidion/sdk", () => ({
  assertJwtEmailMatchesCommitment: m.assertEmail,
  EmailMismatchError: class EmailMismatchError extends Error {},
  PaylinkService: { computeNonce: () => 7n },
}))
vi.mock("@aztec/aztec.js/fields", () => ({ Fr: { random: () => ({ toBigInt: () => 5n }) } }))
vi.mock("@aztec/aztec.js/addresses", () => ({ EthAddress: { fromString: vi.fn() } }))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ googleClientId: "client" }) }))
vi.mock("../src/platform/auth/useAuthenticator", () => ({ getAuthService: () => ({}) }))
vi.mock("../src/platform/storage/MskWebCryptoProvider", () => ({ MskWebCryptoProvider: class {} }))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
vi.mock("../src/features/paylink/zkJwtProver", () => ({ WebZkJwtProver: class {} }))

const { GoogleSignInCancelledError } = await import("../src/features/paylink/googleAuth")
const { obtainEmailClaimProof } = await import("../src/features/paylink/emailClaim")

const claimer = { toString: () => "0xme", toBigInt: () => 1n }
const lock = { paylinkType: "paylinkEmail", email: "a@b.c", commitment: "0x1" }
const proof = { proof: [], vkey: [], public_inputs: [], email: "a@b.c", provider: "google" }
type ProveCallbacks = { onComplete: () => void; onError: (e: Error) => void }
const proveThen = (fn: () => void) =>
  m.proveInBackground.mockImplementation(
    (_jwt: string, _p: string, _n: bigint, _c: string, callbacks: ProveCallbacks) => {
      fn()
      callbacks.onComplete()
    },
  )

afterEach(() => {
  vi.clearAllMocks()
  m.matchProof.mockResolvedValue(null)
})

describe("obtainEmailClaimProof cancellation", () => {
  it("hands the sign-in the attempt's signal and completes when nothing cancels", async () => {
    const abort = new AbortController()
    const stages: string[] = []
    m.matchProof.mockResolvedValue(null)
    m.signIn.mockResolvedValue("jwt")
    proveThen(() => {})
    m.getCachedZkProof.mockResolvedValue(proof)
    await expect(
      obtainEmailClaimProof(claimer, lock, (s) => stages.push(s), abort.signal),
    ).resolves.toBe(proof)
    expect(m.signIn).toHaveBeenCalledWith(7n, "client", "a@b.c", abort.signal)
    expect(stages).toEqual(["signing-in", "proving-jwt"])
    expect(m.assertEmail).toHaveBeenCalledWith("jwt", "google", 1n, "a@b.c")
  })

  it("a token that lands after Cancel starts no prove", async () => {
    const abort = new AbortController()
    const stages: string[] = []
    m.matchProof.mockResolvedValue(null)
    m.signIn.mockImplementation(async () => {
      abort.abort()
      return "jwt"
    })
    await expect(
      obtainEmailClaimProof(claimer, lock, (s) => stages.push(s), abort.signal),
    ).rejects.toBeInstanceOf(GoogleSignInCancelledError)
    expect(stages).toEqual(["signing-in"])
    expect(m.assertEmail).not.toHaveBeenCalled()
    expect(m.proveInBackground).not.toHaveBeenCalled()
  })

  it("a prove that outran Cancel hands back no proof", async () => {
    const abort = new AbortController()
    m.matchProof.mockResolvedValue(null)
    m.signIn.mockResolvedValue("jwt")
    proveThen(() => abort.abort())
    await expect(
      obtainEmailClaimProof(claimer, lock, undefined, abort.signal),
    ).rejects.toBeInstanceOf(GoogleSignInCancelledError)
    expect(m.getCachedZkProof).not.toHaveBeenCalled()
  })

  it("a cached proof needs no sign-in, cancelled or not", async () => {
    const abort = new AbortController()
    abort.abort()
    m.matchProof.mockResolvedValue(proof)
    await expect(obtainEmailClaimProof(claimer, lock, undefined, abort.signal)).resolves.toBe(proof)
    expect(m.signIn).not.toHaveBeenCalled()
  })
})
