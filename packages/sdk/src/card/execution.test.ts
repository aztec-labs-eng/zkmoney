import { afterEach, expect, it, vi } from "vitest"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { decodeFromAbi, type AbiType } from "@aztec-labs/stdlib/abi"
import { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { ContractService } from "@obsidion/contracts"
import type { ObsidionWallet, SendTxOptions } from "../obsidion/ObsidionWallet.js"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import { CardFastWithdrawalExecution } from "./execution.js"
import {
  cardNativeKeyHash,
  cardWithdrawalDomainFields,
  decodeCardFastWithdrawal,
} from "./fastWithdrawal.js"
import type { RestoredCardVaultDescriptor } from "./restoredVault.js"
const mocks = vi.hoisted(() => ({ restore: vi.fn(), prepare: vi.fn() }))
vi.mock("./restoredVault.js", () => ({ restoreCardVault: mocks.restore }))
vi.mock("@oxide/oxide-client/attested_operations.js", () => ({
  prepareAttestedOperation: mocks.prepare,
}))
const { default: fixture } = await import("./fixtures/fast-withdrawal-v1.json", {
  with: { type: "json" },
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
})
function context() {
  const intent = decodeCardFastWithdrawal(Buffer.from(fixture.bytes, "hex"))
  const key = {
    keyId: fixture.native.keyId,
    revision: new Uint8Array([200, 0, 7]),
    publicKeyX: Buffer.from(fixture.native.publicKeyX, "hex"),
    publicKeyY: Buffer.from(fixture.native.publicKeyY, "hex"),
  }
  const domain = cardWithdrawalDomainFields(intent.domain)
  const p = {
    posting_version: 1n,
    request_window: 180n,
    chain_id: intent.domain.chainId,
    protocol_version: new Fr(6),
    rollup_id: domain.slice(2, 4),
    program_id_hash: domain.slice(4, 6),
    token: intent.domain.token,
    cosigner_registry: intent.domain.token,
    cosigner_registry_class: new Fr(8),
    token_class: new Fr(9),
  }
  const hash = new Fr(44)
  const call = { request: vi.fn().mockResolvedValue(new ExecutionPayload([], [], [], [])) }
  const control = vi.fn().mockReturnValue({
    simulate: vi
      .fn()
      .mockResolvedValue({ result: { cardholder: intent.cardholder, epoch: 0n, nonce: 0n } }),
  })
  mocks.restore.mockResolvedValue({
    config: { program: p, buffer: intent.domain.settlementBuffer },
    programConfigHash: hash,
    contract: { methods: { get_control: control } },
    vault: { fastWithdrawal: vi.fn().mockReturnValue(call) },
  })
  const registry = {
    methods: {
      get_deployment_config: vi.fn().mockReturnValue({
        simulate: vi.fn().mockResolvedValue({
          result: decodeFromAbi(
            fixture.registryReturnTypes.get_deployment_config as AbiType,
            [0n, 0n, ...domain, hash.toBigInt(), 1n, p.protocol_version.toBigInt(), 1n, 0n].map(
              (v) => new Fr(v),
            ),
          ),
        }),
      }),
      get_key: vi.fn().mockReturnValue({
        simulate: vi.fn().mockResolvedValue({
          result: decodeFromAbi(
            fixture.registryReturnTypes.get_key as AbiType,
            [...cardNativeKeyHash(key), 1n, 3n, 0n, 10n, 0n].map((v) => new Fr(v)),
          ),
        }),
      }),
    },
  }
  vi.spyOn(Contract, "at").mockReturnValue(registry as never)
  const capsules = [{ fixture: "prepared-capsule" }]
  mocks.prepare.mockResolvedValue({ capsules })
  const wallet = {
    node: {
      getBlockData: vi.fn().mockResolvedValue({ header: { globalVariables: { timestamp: 1n } } }),
    },
    atAnchor: vi.fn(
      async (read: (anchor: { blockNumber: number; timestamp: bigint }) => Promise<unknown>) => ({
        value: await read({ blockNumber: 8, timestamp: 100n }),
        anchorBlock: 8,
      }),
    ),
    getChainInfo: vi.fn().mockResolvedValue({ chainId: p.chain_id, version: p.protocol_version }),
    tokenImmutables: {},
    ensureTokenImmutablesStored: vi.fn(),
    getDefaultSendOptions: vi.fn().mockRejectedValue(new Error("browser fee unavailable")),
    sendTx: vi.fn(async (_: ExecutionPayload, opts: SendTxOptions<never>) => {
      const payload = await opts.preparePayload!({ blockNumber: 1, timestamp: 1n })
      return { payload }
    }),
  }
  const contracts = { getArtifactForClass: vi.fn().mockResolvedValue({}) }
  const profile = {
    programConfigHash: hash,
    protocolVersion: p.protocol_version,
    registry: { address: p.cosigner_registry, classId: p.cosigner_registry_class },
    domain: intent.domain,
  }
  const execution = new CardFastWithdrawalExecution(
    wallet as unknown as ObsidionWallet,
    contracts as unknown as ContractService,
    { address: intent.vault } as RestoredCardVaultDescriptor,
    {} as RegisteredTeeSigner,
    profile,
    [key],
  )
  const paymentMethod = {
    getExecutionPayload: vi.fn().mockResolvedValue(new ExecutionPayload([], [], [], [])),
  }
  const existingCapsule = { fixture: "existing-capsule" }
  const input = {
    intent,
    sendOptions: {
      additionalScopes: [intent.cardholder],
      fee: { paymentMethod: paymentMethod as never },
      capsules: [existingCapsule as never],
    },
    keyRevision: key.revision,
    signature: Buffer.from(fixture.native.signature, "hex"),
    operationId: "persisted-command-id",
    onTxHash: vi.fn(),
  }
  return {
    execution,
    input,
    wallet,
    registry,
    call,
    capsules,
    profile,
    paymentMethod,
    existingCapsule,
  }
}
it("composes only the Vault call with prepared capsules and the durable hash callback", async () => {
  const c = context()
  const result = await c.execution.submit(c.input)
  expect((result as unknown as { payload: ExecutionPayload }).payload.capsules).toEqual([
    c.existingCapsule,
    ...c.capsules,
  ])
  expect(c.registry.methods.get_key).toHaveBeenCalledWith(BigInt(fixture.native.keyId))
  expect(mocks.prepare).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      intent: expect.objectContaining({
        from: c.input.intent.vault,
        to: c.input.intent.cardholder,
        withdraw: false,
      }),
    }),
  )
  expect(c.wallet.sendTx).toHaveBeenCalledExactlyOnceWith(
    expect.any(ExecutionPayload),
    expect.objectContaining({
      operationId: c.input.operationId,
      onTxHash: c.input.onTxHash,
      additionalScopes: [c.input.intent.cardholder, c.input.intent.vault],
    }),
  )
  expect(c.wallet.getDefaultSendOptions).not.toHaveBeenCalled()
  expect(c.paymentMethod.getExecutionPayload).toHaveBeenCalledTimes(1)
  expect(mocks.prepare.mock.calls[0]![0].paymentMethod).toBe(c.paymentMethod)
  expect(c.wallet.node.getBlockData).not.toHaveBeenCalled()
  expect(c.call.request).toHaveBeenCalledTimes(1)
})
it("rejects unmapped opaque revisions and modified signed amounts before restoration", async () => {
  const c = context()
  await expect(
    c.execution.submit({ ...c.input, keyRevision: new Uint8Array([7]) }),
  ).rejects.toThrow("card_withdrawal_unknown_key_revision")
  await expect(
    c.execution.submit({ ...c.input, intent: { ...c.input.intent, amount: 2n } }),
  ).rejects.toThrow()
  expect(mocks.restore).not.toHaveBeenCalled()
  expect(mocks.prepare).not.toHaveBeenCalled()
})
it("does not retry an uncertain send or prepare a second plan", async () => {
  const c = context()
  c.wallet.sendTx.mockImplementationOnce(async (_, opts) => {
    await opts.preparePayload!({ blockNumber: 1, timestamp: 1n })
    await opts.onTxHash!("persisted-real-hash", { expiresAtMs: 9000 })
    throw new Error("transport interrupted")
  })
  await expect(c.execution.submit(c.input)).rejects.toThrow("transport interrupted")
  expect(c.input.onTxHash).toHaveBeenCalledExactlyOnceWith("persisted-real-hash", {
    expiresAtMs: 9000,
  })
  expect(c.wallet.sendTx).toHaveBeenCalledTimes(1)
  expect(mocks.prepare).toHaveBeenCalledTimes(1)
})

it.each(["programConfigHash", "protocolVersion", "registryAddress", "registryClass", "domain"])(
  "rejects a descriptor outside the trusted profile: %s",
  async (field) => {
    const c = context()
    if (field === "programConfigHash") c.profile.programConfigHash = new Fr(999)
    if (field === "protocolVersion") c.profile.protocolVersion = new Fr(999)
    if (field === "registryAddress")
      c.profile.registry.address = c.input.intent.domain.settlementBuffer
    if (field === "registryClass") c.profile.registry.classId = new Fr(999)
    if (field === "domain") c.profile.domain = { ...c.profile.domain, chainId: new Fr(999) }
    await expect(c.execution.submit(c.input)).rejects.toThrow("card_withdrawal_wrong_profile")
    expect(c.wallet.sendTx).not.toHaveBeenCalled()
    expect(mocks.prepare).not.toHaveBeenCalled()
  },
)

it("constructs authority from the same fresh header and exact committed request window", async () => {
  const c = context()
  const intent = await c.execution.createIntent(77n, c.input.intent.cardholder)
  expect(intent).toMatchObject({
    amount: 77n,
    controllerEpoch: 0n,
    actionNonce: 0n,
    expiresAt: 280n,
  })
  expect(intent.recipient.equals(c.input.intent.cardholder)).toBe(true)
  expect(c.wallet.atAnchor).toHaveBeenCalledWith(expect.any(Function), { fresh: true })
  expect(c.wallet.node.getBlockData).not.toHaveBeenCalled()
  expect(c.wallet.sendTx).not.toHaveBeenCalled()
})
it("refuses constructing authority for a different current account", async () => {
  const c = context()
  await expect(
    c.execution.createIntent(77n, c.input.intent.domain.settlementBuffer),
  ).rejects.toThrow("card_withdrawal_wrong_controller")
})
