import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"

const { instance, resolveSpendMetadata, buildSponsoredTeeOperation } = vi.hoisted(() => ({
  instance: { address: {}, initializationHash: { equals: () => true } },
  resolveSpendMetadata: vi.fn(),
  buildSponsoredTeeOperation: vi.fn(async () => ({
    payload: {},
    sendOpts: { additionalScopes: [] },
  })),
}))
vi.mock("@aztec/stdlib/contract", () => ({
  getContractInstanceFromInstantiationParams: async () => instance,
  getContractClassFromArtifact: async () => ({ id: { toString: () => "0x0" } }),
}))
vi.mock("@aztec/aztec.js/contracts", () => ({
  Contract: { at: () => ({ methods: { claim_to_l1: () => ({}) } }) },
}))
vi.mock("@obsidion/contracts", () => ({
  DEFAULT_CONTRACTS: { paylinkDirect: "paylinkDirect", oxideToken: "oxideToken" },
  ensureContractRegisteredInPXE: vi.fn(),
  vendoredVersions: () => [],
}))
vi.mock("../claimSponsor.js", () => ({
  registerSponsorFpc: async () => ({}),
  contractClassWitness: async () => ({}),
}))
vi.mock("../sponsoredTeeOperation.js", () => ({ buildSponsoredTeeOperation }))
vi.mock("./paylinkClaimSubmit.js", () => ({ buildOperationCall: vi.fn() }))
vi.mock("./paylinkKeys.js", () => ({
  reconstructPaylinkPublicKeys: async () => ({}),
  registerPaylinkContractWithKeys: vi.fn(),
  registerEscrowTagSecret: vi.fn(),
}))
vi.mock("./paylinkSpendMetadata.js", () => ({
  makePaylinkSpendMetadataResolver: resolveSpendMetadata,
}))

const { exitPaylinkWithVoucher } = await import("./paylinkVoucher.js")

describe("voucher exit funding hash", () => {
  it.each([undefined, new TxHash(new Fr(123)).toString()])(
    "passes the optional funding hash (%s) to the note metadata resolver",
    async (txHash) => {
      const sendTx = vi.fn(async () => ({ receipt: { txHash: "0xexit", blockNumber: 1 } }))
      await expect(
        exitPaylinkWithVoucher({
          params: { paylinkType: "paylinkDirect", amount: 100n, txHash },
          processorTip: 0n,
          wallet: { registerSender: vi.fn(), sendTx },
          contractService: { getArtifactForContract: async () => ({}) },
          sponsor: {},
          l1Recipient: { toString: () => "0xrecipient", isZero: () => false },
        } as never),
      ).resolves.toMatchObject({ txHash: "0xexit" })
      expect(resolveSpendMetadata).toHaveBeenLastCalledWith(
        instance,
        txHash ? TxHash.fromString(txHash) : undefined,
        expect.any(Object),
      )
      expect(sendTx).toHaveBeenCalledOnce()
    },
  )
})
