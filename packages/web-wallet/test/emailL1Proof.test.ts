import { beforeEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress } from "@aztec/aztec.js/addresses"
import type { PaylinkParams } from "@obsidion/sdk"

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  generate: vi.fn(),
  assertEmail: vi.fn(),
  nonce: vi.fn(() => "nonce"),
  auth: vi.fn(() => {
    throw new Error("Account access is forbidden")
  }),
}))
vi.mock("../src/features/paylink/googleAuth", () => ({ signInWithGoogleIdToken: mocks.login }))
vi.mock("../src/features/paylink/zkJwtProver", () => ({ WebZkJwtProver: class {} }))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ googleClientId: "google-client" }) }))
vi.mock("../src/platform/auth/useAuthenticator", () => ({ getAuthService: mocks.auth }))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
vi.mock("../src/platform/storage/MskWebCryptoProvider", () => ({ MskWebCryptoProvider: class {} }))
vi.mock("@obsidion/sdk", () => ({
  assertJwtEmailMatchesCommitment: mocks.assertEmail,
  PaylinkService: { computeNonce: mocks.nonce },
  EmailMismatchError: class extends Error {},
}))
vi.mock("@obsidion/front-core", () => ({
  generateZkJwtProof: mocks.generate,
  EncryptedStorageAdapter: class {},
  ZkJwtService: class {},
  ZkJwtStorage: class {},
}))
const { obtainEmailL1Proof } = await import("../src/features/paylink/emailClaim")
const recipient = "0x2222222222222222222222222222222222222222"
const caller = EthAddress.fromString(recipient).toField()
const params = { commitment: new Fr(3), email: "a@example.com" } as PaylinkParams
const bundle = () => ({
  proof: ["proof"],
  vkey: ["key"],
  publicInputs: [caller.toString(), "0x02", "0x03", "0x04", "0x05", "0x06", "0x07"],
  metadata: { email: params.email },
})
beforeEach(() => {
  vi.clearAllMocks()
  mocks.login.mockResolvedValue("jwt")
  mocks.generate.mockResolvedValue(bundle())
  mocks.assertEmail.mockImplementation(() => {})
})

describe("email withdrawal verification", () => {
  it("opens Google immediately and binds the nonce and prover to the Ethereum field without account access", async () => {
    const controller = new AbortController()
    const result = obtainEmailL1Proof(recipient, params, vi.fn(), () => true, controller.signal)
    expect(mocks.login).toHaveBeenCalledWith(
      "nonce",
      "google-client",
      params.email,
      controller.signal,
    )
    await expect(result).resolves.toMatchObject({ public_inputs: bundle().publicInputs })
    expect(mocks.nonce).toHaveBeenCalledWith(expect.any(BigInt), caller.toBigInt())
    expect(mocks.generate).toHaveBeenCalledWith(
      expect.anything(),
      "jwt",
      "google",
      expect.any(BigInt),
      caller.toString(),
      expect.any(Function),
    )
    expect(mocks.auth).not.toHaveBeenCalled()
  })

  it("rejects the wrong email before proving", async () => {
    mocks.assertEmail.mockImplementation(() => {
      throw new Error("Wrong email")
    })
    await expect(obtainEmailL1Proof(recipient, params, vi.fn(), () => true)).rejects.toThrow(
      "Wrong email",
    )
    expect(mocks.generate).not.toHaveBeenCalled()
  })

  it("does not start proving after the attempt closes during OAuth", async () => {
    let resolve!: (jwt: string) => void
    mocks.login.mockReturnValue(
      new Promise<string>((r) => {
        resolve = r
      }),
    )
    let active = true
    const pending = obtainEmailL1Proof(recipient, params, vi.fn(), () => active)
    active = false
    resolve("jwt")
    await expect(pending).rejects.toThrow("Cancelled")
    expect(mocks.generate).not.toHaveBeenCalled()
  })

  it("discards a late proof and rejects a mismatched returned destination", async () => {
    mocks.generate.mockImplementationOnce(async () => {
      active = false
      return bundle()
    })
    let active = true
    await expect(obtainEmailL1Proof(recipient, params, vi.fn(), () => active)).rejects.toThrow(
      "Cancelled",
    )
    mocks.generate.mockResolvedValueOnce({
      ...bundle(),
      publicInputs: ["0x01", ...bundle().publicInputs.slice(1)],
    })
    await expect(obtainEmailL1Proof(recipient, params, vi.fn(), () => true)).rejects.toThrow(
      /destination/,
    )
  })

  it("propagates popup and prover errors so the UI can retry", async () => {
    mocks.login.mockRejectedValueOnce(new Error("Popup closed"))
    await expect(obtainEmailL1Proof(recipient, params, vi.fn(), () => true)).rejects.toThrow(
      "Popup closed",
    )
    mocks.generate.mockRejectedValueOnce(new Error("Prover failed"))
    await expect(obtainEmailL1Proof(recipient, params, vi.fn(), () => true)).rejects.toThrow(
      "Prover failed",
    )
  })
})
