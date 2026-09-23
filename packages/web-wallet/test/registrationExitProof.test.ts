/**
 * The email proof a registration exit carries binds to the registration SIPA: the cache is keyed
 * by that address as the caller, so a proof made for the L2 account is never reused for the exit
 * and the exit's proof is never reused for an L2 claim; a proof for the same address and link
 * skips OAuth; and a bundle bound elsewhere is refused.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress } from "@aztec/aztec.js/addresses"

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  assertEmail: vi.fn(),
  nonce: vi.fn(() => "nonce"),
  match: vi.fn(),
  getCached: vi.fn(),
  prove: vi.fn(),
  isProving: false,
  waitForProof: vi.fn(async () => {}),
}))
vi.mock("../src/features/paylink/googleAuth", () => ({ signInWithGoogleIdToken: mocks.login }))
vi.mock("../src/features/paylink/zkJwtProver", () => ({ WebZkJwtProver: class {} }))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ googleClientId: "google-client" }) }))
vi.mock("../src/platform/auth/useAuthenticator", () => ({ getAuthService: () => ({}) }))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
vi.mock("../src/platform/storage/MskWebCryptoProvider", () => ({ MskWebCryptoProvider: class {} }))
vi.mock("@obsidion/sdk", () => ({
  assertJwtEmailMatchesCommitment: mocks.assertEmail,
  PaylinkService: { computeNonce: mocks.nonce },
  EmailMismatchError: class EmailMismatchError extends Error {
    constructor(_: unknown) {
      super("mismatch")
    }
  },
}))
vi.mock("@obsidion/front-core", () => ({
  generateZkJwtProof: vi.fn(),
  EncryptedStorageAdapter: class {},
  ZkJwtStorage: class {},
  ZkJwtService: class {
    matchProofForPaylink = mocks.match
    getCachedZkProof = mocks.getCached
    get isProving() {
      return mocks.isProving
    }
    waitForProof = mocks.waitForProof
    proveInBackground(
      jwt: string,
      provider: string,
      preimage: bigint,
      caller: string,
      callbacks: { onComplete: () => void; onError: (e: Error) => void },
    ) {
      mocks.prove(jwt, provider, preimage, caller)
      callbacks.onComplete()
    }
  },
}))
const { obtainRegistrationExitProof, obtainEmailClaimProof } = await import(
  "../src/features/paylink/emailClaim"
)

const sipa = "0x2222222222222222222222222222222222222222"
const sipaField = EthAddress.fromString(sipa).toField()
const l2Account = { toString: () => new Fr(9).toString(), toBigInt: () => 9n }
const commitment = new Fr(3).toString()
const params = { paylinkType: "paylinkEmail", commitment, email: "a@example.com" }
const bundle = (caller: string) => ({
  proof: ["proof"],
  vkey: ["key"],
  public_inputs: [caller, "0x02", commitment, "0x04", "0x05", "0x06", "0x07"],
  email: params.email,
  provider: "google" as const,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isProving = false
  mocks.login.mockResolvedValue("jwt")
  mocks.assertEmail.mockImplementation(() => {})
  mocks.match.mockResolvedValue(null)
  mocks.getCached.mockResolvedValue(bundle(sipaField.toString()))
})

describe("a registration exit's email proof", () => {
  it("signs in with a nonce bound to the SIPA's field and proves for that caller", async () => {
    const stages: string[] = []
    const proof = await obtainRegistrationExitProof(sipa, params, (s) => stages.push(s))
    expect(mocks.nonce).toHaveBeenCalledWith(expect.any(BigInt), sipaField.toBigInt())
    expect(mocks.login).toHaveBeenCalledWith("nonce", "google-client", params.email)
    expect(mocks.prove).toHaveBeenCalledWith(
      "jwt",
      "google",
      expect.any(BigInt),
      sipaField.toString(),
    )
    expect(mocks.getCached).toHaveBeenCalledWith(sipaField.toString(), commitment)
    expect(proof.public_inputs[0]).toBe(sipaField.toString())
    expect(stages).toEqual(["signing-in", "proving-jwt"])
  })

  it("looks the cache up by the SIPA, so an account-bound proof never serves and a SIPA-bound one skips OAuth", async () => {
    // The cache holds the account's proof for this link: keyed by the account, it does not match.
    mocks.match.mockImplementation(async (caller: string) =>
      caller === l2Account.toString() ? bundle(l2Account.toString()) : null,
    )
    await obtainRegistrationExitProof(sipa, params)
    expect(mocks.match).toHaveBeenCalledWith(sipaField.toString(), "paylinkEmail", commitment)
    expect(mocks.login).toHaveBeenCalledOnce()

    // A resumed attempt for the same SIPA and link: cached under the SIPA, no OAuth.
    mocks.login.mockClear()
    mocks.match.mockImplementation(async (caller: string) =>
      caller === sipaField.toString() ? bundle(sipaField.toString()) : null,
    )
    const proof = await obtainRegistrationExitProof(sipa, params)
    expect(mocks.login).not.toHaveBeenCalled()
    expect(proof.public_inputs[0]).toBe(sipaField.toString())

    // And the account's own claim never sees the SIPA-bound bundle.
    await obtainEmailClaimProof(l2Account, params)
    expect(mocks.match).toHaveBeenLastCalledWith(l2Account.toString(), "paylinkEmail", commitment)
    expect(mocks.login).toHaveBeenCalledOnce()
  })

  it("refuses a bundle bound to another address, cached or fresh", async () => {
    mocks.match.mockResolvedValue(bundle(l2Account.toString()))
    await expect(obtainRegistrationExitProof(sipa, params)).rejects.toThrow(/registration address/)
    mocks.match.mockResolvedValue(null)
    mocks.getCached.mockResolvedValue(bundle(l2Account.toString()))
    await expect(obtainRegistrationExitProof(sipa, params)).rejects.toThrow(/registration address/)
  })

  it("waits for a prove already running before starting its own", async () => {
    mocks.isProving = true
    await obtainRegistrationExitProof(sipa, params)
    expect(mocks.waitForProof).toHaveBeenCalledOnce()
    expect(mocks.prove).toHaveBeenCalledOnce()
  })

  it("reports a wrong email before proving, and a miss after it as a mismatch", async () => {
    mocks.assertEmail.mockImplementationOnce(() => {
      throw new Error("Wrong email")
    })
    await expect(obtainRegistrationExitProof(sipa, params)).rejects.toThrow("Wrong email")
    expect(mocks.prove).not.toHaveBeenCalled()
    mocks.getCached.mockResolvedValueOnce(null)
    await expect(obtainRegistrationExitProof(sipa, params)).rejects.toThrow("mismatch")
  })
})
