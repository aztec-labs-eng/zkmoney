// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import type { OxideEnvTuple } from "@obsidion/core/types"

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  generate: vi.fn(),
  assertEmail: vi.fn(),
  nonce: vi.fn(() => "nonce"),
}))
vi.mock("../../../../src/features/paylink/googleRelay", () => ({
  signInWithGoogleIdToken: mocks.login,
}))
vi.mock("../../../../src/features/paylink/zkJwtProver", () => ({ WebZkJwtProver: class {} }))
vi.mock("../../../../src/platform/storage/MskWebCryptoProvider", () => ({
  MskWebCryptoProvider: class {},
}))
vi.mock("@obsidion/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@obsidion/sdk")>()
  return {
    ...actual,
    assertJwtEmailMatchesCommitment: mocks.assertEmail,
    PaylinkService: { computeNonce: mocks.nonce },
    EmailMismatchError: class extends Error {},
  }
})
vi.mock("@obsidion/front-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@obsidion/front-core")>()
  return { generateZkJwtProof: mocks.generate, requireTupleField: actual.requireTupleField }
})
const { emailL1Caller, obtainEmailL1Proof } = await import(
  "../../../../src/features/paylink/emailClaim"
)
const { paylinkL1Caller, plainUserPayload, stablecoinUserPayload } = await vi.importActual<
  typeof import("@obsidion/sdk")
>("@obsidion/sdk")
const page = { config: { googleClientId: "google-client" }, noirWasm: async () => {} } as never
const recipient = "0x2222222222222222222222222222222222222222"
const executor = "0x3333333333333333333333333333333333333333"
const stablecoinExecutor = "0x5555555555555555555555555555555555555555"
const tuple = {
  plainWithdrawalExecutor: executor,
  stablecoinWithdrawalExecutor: stablecoinExecutor,
} as OxideEnvTuple
const caller = await emailL1Caller(tuple, recipient, "stablecoin")
const params = {
  paylinkType: "paylinkEmail",
  commitment: new Fr(3).toString(),
  email: "a@example.com",
}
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

describe("email withdrawal caller", () => {
  it("binds the stablecoin executor and its payload to the recipient, the plain ones to a swap escrow", async () => {
    expect(caller.equals(EthAddress.fromString(recipient).toField())).toBe(false)
    expect(
      caller.equals(
        await paylinkL1Caller({
          executor: EthAddress.fromString(stablecoinExecutor),
          userPayload: stablecoinUserPayload(EthAddress.fromString(recipient)),
        }),
      ),
    ).toBe(true)
    const escrow = "0x4444444444444444444444444444444444444444"
    expect(
      (await emailL1Caller(tuple, escrow, "plain")).equals(
        await paylinkL1Caller({
          executor: EthAddress.fromString(executor),
          userPayload: plainUserPayload(EthAddress.fromString(escrow)),
        }),
      ),
    ).toBe(true)
    expect((await emailL1Caller(tuple, escrow, "stablecoin")).equals(caller)).toBe(false)
    expect((await emailL1Caller(tuple, recipient, "plain")).equals(caller)).toBe(false)
  })
})

describe("email withdrawal verification", () => {
  it("opens Google immediately and binds the nonce and prover to the caller without account access", async () => {
    const controller = new AbortController()
    const result = obtainEmailL1Proof(page, caller, params, vi.fn(), () => true, controller.signal)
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
  })

  it("discards a late proof and rejects a mismatched returned destination", async () => {
    mocks.generate.mockImplementationOnce(async () => {
      active = false
      return bundle()
    })
    let active = true
    await expect(obtainEmailL1Proof(page, caller, params, vi.fn(), () => active)).rejects.toThrow(
      "Cancelled",
    )
    mocks.generate.mockResolvedValueOnce({
      ...bundle(),
      publicInputs: ["0x01", ...bundle().publicInputs.slice(1)],
    })
    await expect(obtainEmailL1Proof(page, caller, params, vi.fn(), () => true)).rejects.toThrow(
      /destination/,
    )
  })
})
