import { describe, expect, it, vi } from "vitest"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"

const { instance, resolveSpendMetadata, buildSponsoredTeeOperation, findEscrowDepositTx } =
  vi.hoisted(() => ({
    instance: {
      address: { toString: () => "0xescrow" },
      initializationHash: {},
      currentContractClassId: { equals: () => true },
    },
    resolveSpendMetadata: vi.fn(),
    buildSponsoredTeeOperation: vi.fn(async () => ({
      payload: {},
      sendOpts: { additionalScopes: [] },
    })),
    findEscrowDepositTx: vi.fn(),
  }))
vi.mock("@aztec/stdlib/contract", () => ({
  getContractInstanceFromInstantiationParams: async () => instance,
}))
vi.mock("@aztec/aztec.js/contracts", () => ({
  Contract: {
    at: () => ({
      address: instance.address,
      methods: {
        claim_to_l1: (...args: unknown[]) => claimToL1(...(args as [])),
        // A 100-unit escrow note: `data` packs the amount in its top 16 bytes.
        sync_note: () => ({
          simulate: async () => ({
            result: {
              data: new Fr(100n << 128n),
              refundable_until: Fr.ZERO,
              token_address: AztecAddress.ZERO,
            },
          }),
        }),
      },
    }),
  },
}))
vi.mock("@obsidion/contracts", () => ({
  DEFAULT_CONTRACTS: { paylinkDirect: "paylinkDirect", oxideToken: "oxideToken" },
  ensureContractRegisteredInPXE: vi.fn(),
}))
vi.mock("../claimSponsor.js", () => ({
  chainInfoFields: async () => ({ chainId: new Fr(31337n), version: new Fr(1n) }),
  registerSponsorFpc: async () => ({}),
  contractClassWitness: async () => ({}),
  linkChainInfo: async () => ({ chainId: 31337, rollupVersion: 1 }),
}))
vi.mock("../sponsoredTeeOperation.js", () => ({ buildSponsoredTeeOperation }))
vi.mock("./paylinkClaimSubmit.js", () => ({ buildOperationCall: vi.fn() }))
vi.mock("./paylinkKeys.js", () => ({
  derivePaylinkKeys: async () => ({ publicKeys: {}, secretKey: {} }),
  registerPaylinkContractWithKeys: vi.fn(),
  registerEscrowTagSecret: vi.fn(),
}))
vi.mock("./paylinkRecovery.js", () => ({ findEscrowDepositTx }))
vi.mock("./paylinkSpendMetadata.js", () => ({
  makePaylinkSpendMetadataResolver: resolveSpendMetadata,
}))

const { exitPaylinkWithVoucher } = await import("./paylinkVoucher.js")

const params = { paylinkType: "paylinkDirect", classId: {}, chainId: 31337, rollupVersion: 1 }
const getArtifactForContract = vi.fn(async () => ({}))
const claimToL1 = vi.fn(() => ({}))
const exit = (
  processorTip = 0n,
  tokenAddress = AztecAddress.ZERO,
  extra: { proverTip?: bigint; expectedAmount?: bigint } = {},
) =>
  exitPaylinkWithVoucher({
    params,
    tokenAddress,
    withdrawal: { tuple: { l2Token: tokenAddress.toString(), withdrawalProtocol: "legacy" } },
    processorTip,
    ...extra,
    wallet: {
      registerSender: vi.fn(),
      node: {},
      sendTx: vi.fn(async () => ({ receipt: { txHash: "0xexit", blockNumber: 1 } })),
    },
    contractService: { getArtifactForContract },
    sponsor: {},
    l1Recipient: EthAddress.fromString("0x2222222222222222222222222222222222222222"),
  } as never)

describe("voucher exit", () => {
  it("anchors the token artifact lookup to the withdrawal source", async () => {
    findEscrowDepositTx.mockResolvedValue(undefined)
    const tokenAddress = AztecAddress.ZERO

    await expect(exit(0n, tokenAddress)).resolves.toMatchObject({ txHash: "0xexit" })

    expect(getArtifactForContract).toHaveBeenCalledWith("oxideToken", tokenAddress)
  })

  it.each([undefined, new TxHash(new Fr(123))])(
    "anchors the note metadata on the deposit tx found on chain (%s)",
    async (txHash) => {
      findEscrowDepositTx.mockResolvedValue(txHash ? { txHash, l2BlockNumber: 3 } : undefined)
      await expect(exit()).resolves.toMatchObject({ txHash: "0xexit", amount: 100n })
      expect(resolveSpendMetadata).toHaveBeenLastCalledWith(instance, txHash, expect.any(Object))
      // The escrow note sizes the burn; the link carries no amount.
      const [, args] = vi.mocked(buildSponsoredTeeOperation).mock.lastCall as unknown as [
        unknown,
        Record<string, unknown>,
      ]
      expect(args).toMatchObject({ expectedWithdrawalAmount: 100n })
    },
  )

  it("refuses a token that differs from the escrow note before constructing a burn", async () => {
    buildSponsoredTeeOperation.mockClear()
    await expect(exit(0n, AztecAddress.fromStringUnsafe(new Fr(123).toString()))).rejects.toThrow(
      "note token differs",
    )
    expect(buildSponsoredTeeOperation).not.toHaveBeenCalled()
  })

  it("refuses tips the escrow note cannot cover", async () => {
    findEscrowDepositTx.mockResolvedValue(undefined)
    await expect(exit(100n)).rejects.toThrow(/tips/)
  })

  it("passes an explicit prover tip to the burn and reports both tips it used", async () => {
    findEscrowDepositTx.mockResolvedValue(undefined)
    claimToL1.mockClear()
    await expect(exit(3n, AztecAddress.ZERO, { proverTip: 7n })).resolves.toMatchObject({
      amount: 100n,
      processorTip: 3n,
      proverTip: 7n,
    })
    expect(claimToL1).toHaveBeenCalledWith(expect.anything(), 3n, 7n)
    // Left unset, the prover tip is zero: a caller that needs one has to say so.
    await expect(exit(3n)).resolves.toMatchObject({ proverTip: 0n })
    expect(claimToL1).toHaveBeenLastCalledWith(expect.anything(), 3n, 0n)
  })

  it("refuses an escrow whose amount is not the one the exit was priced on", async () => {
    findEscrowDepositTx.mockResolvedValue(undefined)
    buildSponsoredTeeOperation.mockClear()
    await expect(exit(0n, AztecAddress.ZERO, { expectedAmount: 99n })).rejects.toThrow(
      /balance changed/,
    )
    expect(buildSponsoredTeeOperation).not.toHaveBeenCalled()
    await expect(exit(0n, AztecAddress.ZERO, { expectedAmount: 100n })).resolves.toMatchObject({
      amount: 100n,
    })
  })
})
