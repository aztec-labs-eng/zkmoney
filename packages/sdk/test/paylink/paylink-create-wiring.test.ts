/**
 * Call-site wiring guard for `PaylinkService.createPaylinkContract`.
 *
 * `serviceBase-silent.test.ts` proves `sendAndWait` behaves correctly WHEN
 * `silent: true` is supplied. This test pins the other half: that
 * `createPaylinkContract` actually SUPPLIES `{ silent: true, kind:
 * "paylink-create" }` (plus the sender `from` and the paylink-instance
 * `additionalScopes`) when it dispatches. The live PXE round-trip tests
 * (direct/happy-path, alpha_paylink_deposit) return ciphertext/txHash and
 * claim/refund regardless of these options — so a future edit dropping
 * `silent: true` would reintroduce the tracked-tx status row / proving-UI
 * reset this refactor removed WITHOUT any existing test going red. This test
 * closes that gap by spying `sendAndWait` and asserting the options it's
 * handed.
 *
 * The whole `createPaylinkContract` prelude (artifact load, authwit, the
 * real `prepareDepositSubmit` sim + TEE sign) is stubbed out — only the
 * dispatch wiring is under test.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec/constants"

const { depositSpy } = vi.hoisted(() => ({
  depositSpy: vi.fn(() => ({ __fake: "depositInteraction" })),
}))

// Stub `prepareDepositSubmit` so the dispatch test never runs buildTeeOperation
// / simulation / TEE signing — it just hands back a fake { batchCall, sendOpts }.
vi.mock("../../src/services/paylink/paylinkDepositSubmit.js", () => ({
  prepareDepositSubmit: vi.fn(async () => ({
    batchCall: { __fake: "batchCall" },
    sendOpts: { additionalScopes: [], fee: {} },
  })),
}))

// Stub `Contract.at` so we don't need a real artifact ABI to build the deposit
// interaction; preserve all other exports.
vi.mock("@aztec/aztec.js/contracts", async (importActual) => {
  const actual = await importActual<typeof import("@aztec/aztec.js/contracts")>()
  return {
    ...actual,
    Contract: {
      ...(actual.Contract as object),
      at: vi.fn(() => ({
        methods: {
          deposit: depositSpy,
        },
      })),
    },
  }
})

// Stub paylink key derivation/registration — part of the create prelude, not
// the dispatch wiring under test. Avoids computePartialAddress on a fake instance.
vi.mock("../../src/services/paylink/paylinkKeys.js", () => ({
  derivePaylinkKeys: vi.fn(async () => ({
    publicKeys: { masterTaggingPublicKey: "fake-tpk" },
    secretKey: "fake-secret",
    taggingSecret: "fake-tagging-secret",
    taggingPublicKey: "fake-tpk",
  })),
  registerPaylinkContractWithKeys: vi.fn(async () => undefined),
  reconstructPaylinkPublicKeys: vi.fn(async () => ({})),
}))

import { PaylinkService } from "../../src/services/PaylinkService.js"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"

const INSTANCE_ADDR = AztecAddress.fromBigIntUnsafe(33n)
const SENDER_ADDR = AztecAddress.fromBigIntUnsafe(11n)

function makeService(configuredProofRegistry?: AztecAddress) {
  const wallet: any = {
    node: {},
    registerContract: vi.fn().mockResolvedValue(undefined),
    getDefaultSendOptions: vi.fn(async () => ({})),
  }
  const sender: any = { getAddress: () => SENDER_ADDR }
  const tokenService: any = {
    tokenAddress: AztecAddress.fromBigIntUnsafe(44n), // must equal emailInitParams.token
    constructTransferCallAuthwit: vi.fn().mockResolvedValue({}),
    getTokenContract: vi.fn().mockResolvedValue({ address: AztecAddress.fromBigIntUnsafe(22n) }),
  }
  const teeSignerStub: any = {}
  const service = new PaylinkService(
    wallet,
    sender,
    tokenService,
    { getContractAddress: vi.fn(async () => configuredProofRegistry) } as any,
    undefined,
    teeSignerStub,
  )

  // Stub the artifact/instance derivation (deploys + secret-key derivation).
  ;(service as any).getContractInstance = vi.fn().mockResolvedValue({
    instance: { address: INSTANCE_ADDR, initializationHash: Fr.fromString("0x99") },
    secret: Fr.fromString("0x77"),
    artifact: {},
  })

  // Spy `sendAndWait` so the wiring (silent / kind / sendOptions) is captured
  // without dispatching a real tx. `sentTx` resolves with the self-delivery
  // paylink offchain message the extraction logic looks for.
  const sentMessage = {
    contractAddress: INSTANCE_ADDR,
    recipient: INSTANCE_ADDR,
    payload: new Array(PRIVATE_LOG_CIPHERTEXT_LEN + 2).fill(Fr.ZERO),
  }
  const sendAndWaitSpy = vi.spyOn(service as any, "sendAndWait").mockReturnValue({
    txPromise: Promise.resolve({ txHash: "0xabc", receipt: {} }),
    txHash: Promise.resolve("0xabc"),
    sentTx: Promise.resolve({
      txHash: "0xabc",
      offchainMessages: [sentMessage],
      offchainEffects: [],
    }),
  })

  return { service, sendAndWaitSpy }
}

const emailInitParams = {
  amount: 1_000_000n,
  hash: Fr.fromString("0x1234"),
  token: AztecAddress.fromBigIntUnsafe(44n),
  from_claimable: 0n,
  until_claimable: 86_400n,
  registry_address: AztecAddress.fromBigIntUnsafe(55n),
  proof_registry_address: AztecAddress.fromBigIntUnsafe(77n),
  vkey_hash: Fr.fromString("0x66"),
  paylinkKeys: {
    publicKeys: { masterTaggingPublicKey: "fake-tpk" },
    secretKey: Fr.fromString("0x77"),
    taggingSecret: Fr.fromString("0x88"),
    taggingPublicKey: "fake-tpk",
  } as any,
}

describe("PaylinkService.createPaylinkContract — dispatch wiring", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("dispatches via sendAndWait with silent:true and kind:paylink-create", async () => {
    const { service, sendAndWaitSpy } = makeService()

    const params = await service.createPaylinkContract(
      emailInitParams,
      DEFAULT_CONTRACTS.paylinkEmail,
      { operationId: "op-123", resolveSpendMetadata: async () => ({} as any) },
    )

    expect(sendAndWaitSpy).toHaveBeenCalledTimes(1)
    const opts = sendAndWaitSpy.mock.calls[0]![2] as any
    expect(opts.silent).toBe(true)
    expect(opts.kind).toBe("paylink-create")
    expect(opts.operationId).toBe("op-123")
    expect(opts.sendOptions.from).toBe(SENDER_ADDR)
    expect(opts.sendOptions.additionalScopes).toEqual([INSTANCE_ADDR])
    // Self-tag: deposit notes tagged (paylink → paylink) for cold discovery.
    expect(opts.sendOptions.sendMessagesAs).toBe(INSTANCE_ADDR)

    // Deposit values are private calldata. The paylink instance itself is initializerless, so
    // these values do not influence its deterministic initialization hash/address.
    // Both flavors take the funding account last — refund rights bind to it.
    expect(depositSpy).toHaveBeenCalledWith(
      emailInitParams.amount,
      emailInitParams.proof_registry_address,
      emailInitParams.registry_address,
      emailInitParams.hash,
      emailInitParams.from_claimable,
      emailInitParams.until_claimable,
      emailInitParams.token,
      SENDER_ADDR,
    )

    // txHash is read off the `sentTx` result, not txPromise.
    expect(params.txHash).toBe("0xabc")
  })

  it("resolves the configured proof registry without interpreting the legacy vkey hash as an address", async () => {
    const configured = AztecAddress.fromBigIntUnsafe(88n)
    const { service } = makeService(configured)
    await service.createPaylinkContract(
      { ...emailInitParams, proof_registry_address: undefined },
      DEFAULT_CONTRACTS.paylinkEmail,
      { resolveSpendMetadata: async () => ({} as any) },
    )
    expect(depositSpy.mock.calls[0]).toEqual([
      emailInitParams.amount, configured, emailInitParams.registry_address, emailInitParams.hash,
      emailInitParams.from_claimable, emailInitParams.until_claimable, emailInitParams.token, SENDER_ADDR,
    ])
  })

  it.each([undefined, AztecAddress.ZERO])("rejects a missing or zero proof registry before deposit (%s)", async (address) => {
    const { service, sendAndWaitSpy } = makeService()
    await expect(service.createPaylinkContract(
      { ...emailInitParams, proof_registry_address: address },
      DEFAULT_CONTRACTS.paylinkEmail,
    )).rejects.toThrow("configure paylinkProofRegistry or pass it explicitly")
    expect(depositSpy).not.toHaveBeenCalled()
    expect(sendAndWaitSpy).not.toHaveBeenCalled()
  })

  it("passes direct-paylink deposit values as private calldata in ABI order", async () => {
    const { service } = makeService()

    await service.createPaylinkContract(
      emailInitParams,
      DEFAULT_CONTRACTS.paylinkDirect,
      { resolveSpendMetadata: async () => ({} as any) },
    )

    expect(depositSpy).toHaveBeenCalledWith(
      emailInitParams.amount,
      emailInitParams.from_claimable,
      emailInitParams.until_claimable,
      emailInitParams.token,
      SENDER_ADDR,
    )
  })
})
