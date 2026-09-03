/**
 * Wiring guard for `claimSponsoredPaylinkToL1`: the burn recipient and the TEE-unsigned broadcast
 * reach `buildSponsoredTeeOperation` unchanged, and no account intent rides the batch — the bearer
 * link (or the proof bound to the recipient) is the credential. Everything past interaction
 * building is stubbed; the sandbox suites under `direct/` and `email/` cover the real burn.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { EthAddress } from "@aztec/aztec.js/addresses"
import {
  PROOF_FIELD_COUNT,
  VKEY_FIELD_COUNT,
  ZKJWT_PUBLIC_INPUT_COUNT,
} from "@obsidion/core/constants"

const INSTANCE_ADDR = AztecAddress.fromBigIntUnsafe(33n)
const USER_ADDR = AztecAddress.fromBigIntUnsafe(11n)
const TOKEN_ADDR = AztecAddress.fromBigIntUnsafe(44n)
const FPC_ADDR = AztecAddress.fromBigIntUnsafe(55n)

const { claimToL1Spy } = vi.hoisted(() => ({
  claimToL1Spy: vi.fn(() => ({ __fake: "claimToL1Interaction" })),
}))

vi.mock("@aztec/aztec.js/contracts", async (importActual) => {
  const actual = await importActual<typeof import("@aztec/aztec.js/contracts")>()
  return {
    ...actual,
    Contract: {
      ...(actual.Contract as object),
      at: vi.fn(() => ({ methods: { claim_to_l1: claimToL1Spy } })),
    },
  }
})

vi.mock("../../src/services/paylink/paylinkKeys.js", () => ({
  reconstructPaylinkPublicKeys: vi.fn(async () => ({ __fake: "publicKeys" })),
  registerEscrowTagSecret: vi.fn(async () => undefined),
}))

vi.mock("../../src/services/claimSponsor.js", () => ({
  chainInfoFields: vi.fn(async () => ({ chainId: new Fr(31337n), version: new Fr(1n) })),
  contractClassWitness: vi.fn(async () => ({ __fake: "classWitness" })),
  registerSponsorFpc: vi.fn(async () => ({ __fake: "fpcArtifact" })),
  buildAccountBatchCall: vi.fn(async () => ({ __fake: "accountCall" })),
}))

vi.mock("../../src/services/sponsoredTeeOperation.js", () => ({
  buildSponsoredTeeOperation: vi.fn(async () => ({
    payload: { __fake: "payload" },
    sendOpts: {
      additionalScopes: [INSTANCE_ADDR],
      finalize: { __fake: "finalize" },
      fee: { __fake: "fee" },
    },
  })),
}))

import { PaylinkService } from "../../src/services/PaylinkService.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { buildSponsoredTeeOperation } from "../../src/services/sponsoredTeeOperation.js"
import { buildAccountBatchCall } from "../../src/services/claimSponsor.js"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"

function makeAccount() {
  const account = Object.create(ObsidionAccount.prototype) as ObsidionAccount
  return Object.assign(account, {
    getAddress: () => USER_ADDR,
    getAuthProvider: () => ({ createAuthWit: vi.fn(async () => ({ __fake: "authwit" })) }),
  })
}

function makeService() {
  const sendTx = vi.fn(async (_payload: unknown, _opts: unknown) => ({
    receipt: { txHash: { toString: () => "0xabc" } },
  }))
  const wallet: any = { node: {}, sendTx, registerSender: vi.fn(async () => undefined) }
  const tokenService: any = {
    tokenAddress: TOKEN_ADDR,
    getTokenContract: vi.fn(async () => ({ address: TOKEN_ADDR, methods: {} })),
  }
  const service = new PaylinkService(
    wallet,
    makeAccount(),
    tokenService,
    { getArtifactForContract: vi.fn(async () => ({ __fake: "artifact" })) } as any,
    undefined,
    { __fake: "teeSigner" } as any,
  )
  ;(service as any).reconstructPaylinkContract = vi.fn(async () => ({
    contract: { methods: { claim_to_l1: claimToL1Spy } },
    instance: {
      address: INSTANCE_ADDR,
      initializationHash: Fr.ZERO,
      publicKeys: { __fake: "publicKeys" },
    },
  }))
  return { service, sendTx }
}

const sponsor = {
  fpcAddress: FPC_ADDR,
  fpcArtifact: { __fake: "fpcArtifact" } as any,
  policy: { __fake: "policy" } as any,
}

const linkParams = {
  secret: Fr.fromString("0x77"),
  initHash: Fr.ZERO,
  txHash: Fr.fromString("0x1234").toString(),
  paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
  amount: 3_000_000_000_000_000_000n,
  taggingPublicKey: { __fake: "taggingPublicKey" } as any,
}

const ESCROW = EthAddress.fromString(`0x${"5a".repeat(20)}`)
const BROADCAST = { __fake: "broadcast" } as never

describe("claimSponsoredPaylinkToL1 wiring", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("burns to the given recipient and rides the broadcast unsigned, with no account intent", async () => {
    const { service, sendTx } = makeService()

    const txHash = await service.claimSponsoredPaylinkToL1(
      linkParams,
      sponsor,
      {
        l1Recipient: ESCROW,
        processorTip: 7n,
        proverTip: 0n,
        teeUnsignedInteractions: [BROADCAST],
      },
      { operationId: "op-1" },
    )

    expect(txHash).toBe("0xabc")
    expect(claimToL1Spy).toHaveBeenCalledWith(ESCROW, 7n, 0n)
    expect(buildAccountBatchCall).not.toHaveBeenCalled()
    const args = vi.mocked(buildSponsoredTeeOperation).mock.calls[0]![1]
    expect(args.teeUnsignedInteractions).toEqual([BROADCAST])
    expect(args.operations).toMatchObject([
      { kind: "outerCall", interaction: { __fake: "claimToL1Interaction" } },
    ])
    expect(args.accountCall).toBeUndefined()
    expect(args.intentHashes).toBeUndefined()
    // The link's amount is untrusted; the finalizer must refuse a note that burns anything else.
    expect(args.expectedWithdrawalAmount).toBe(linkParams.amount)
    const opts = sendTx.mock.calls[0]![1] as any
    expect(opts.sendMessagesAs).toBe(USER_ADDR)
    expect(opts.kind).toBe("paylink-claim")
    expect(opts.operationId).toBe("op-1")
  })

  it("email: rejects a proof bound to another recipient before anything is built", async () => {
    const { service } = makeService()
    const zkProof = {
      vkey: Array.from({ length: VKEY_FIELD_COUNT }, () => "0x01"),
      proof: Array.from({ length: PROOF_FIELD_COUNT }, () => "0x01"),
      public_inputs: [
        EthAddress.fromString(`0x${"6b".repeat(20)}`)
          .toField()
          .toString(),
        ...Array.from({ length: ZKJWT_PUBLIC_INPUT_COUNT - 1 }, () => "0x00"),
      ],
    }

    await expect(
      service.claimSponsoredPaylinkToL1(
        { ...linkParams, paylinkType: DEFAULT_CONTRACTS.paylinkEmail },
        sponsor,
        { l1Recipient: ESCROW, processorTip: 0n, proverTip: 0n, zkProof },
      ),
    ).rejects.toThrow(/not the L1 recipient/)
    expect(buildSponsoredTeeOperation).not.toHaveBeenCalled()
  })
})
