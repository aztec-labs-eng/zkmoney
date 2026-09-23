/**
 * Wiring guard for `claimSponsoredPaylinkToL1`: the burn recipient, the TEE-unsigned broadcast and
 * the link's amount reach `buildSponsoredTeeOperation` unchanged. Everything past interaction
 * building is stubbed; the ClaimFPC sandbox suite covers the real burn.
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

const { fpcArtifact } = vi.hoisted(() => ({
  fpcArtifact: (width: number) => ({
    functions: [
      { name: "sponsor", parameters: [{ name: "calls", type: { kind: "array", length: width } }] },
    ],
  }),
}))

const INSTANCE_ADDR = AztecAddress.fromBigIntUnsafe(33n)
const USER_ADDR = AztecAddress.fromBigIntUnsafe(11n)
const TOKEN_ADDR = AztecAddress.fromBigIntUnsafe(44n)
const FPC_ADDR = AztecAddress.fromBigIntUnsafe(55n)

const { claimToL1Spy, ESCROW_AMOUNT } = vi.hoisted(() => ({
  claimToL1Spy: vi.fn(() => ({ __fake: "claimToL1Interaction" })),
  ESCROW_AMOUNT: 3_000_000_000_000_000_000n,
}))

vi.mock("@aztec/aztec.js/contracts", async (importActual) => {
  const actual = await importActual<typeof import("@aztec/aztec.js/contracts")>()
  return {
    ...actual,
    Contract: {
      ...(actual.Contract as object),
      at: vi.fn(() => ({
        address: INSTANCE_ADDR,
        methods: {
          claim_to_l1: claimToL1Spy,
          // A 3-token escrow note: `data` packs the amount in its top 16 bytes.
          sync_note: () => ({
            simulate: async () => ({
              result: {
                hash: 0n,
                sender_hash: 0n,
                data: ESCROW_AMOUNT << 128n,
                refundable_until: 0n,
                oidc_key_registry: 0n,
                vkey_hash: 0n,
                token_address: 44n,
              },
            }),
          }),
        },
      })),
    },
  }
})

vi.mock("../../src/services/paylink/paylinkKeys.js", () => ({
  derivePaylinkKeys: vi.fn(async () => ({ __fake: "keys" })),
  registerEscrowTagSecret: vi.fn(async () => undefined),
}))

vi.mock("../../src/services/claimSponsor.js", () => ({
  chainInfoFields: vi.fn(async () => ({ chainId: new Fr(31337n), version: new Fr(1n) })),
  contractClassWitness: vi.fn(async () => ({ __fake: "classWitness" })),
  // The sponsor's generation, as the batch builder reads it: a five-call FPC.
  registerSponsorFpc: vi.fn(async () => fpcArtifact(5)),
  authorizeSponsoredBatch: vi.fn(async () => ({
    accountCall: { __fake: "accountCall" },
    intentHashes: [Fr.fromString("0xa11ce")],
    combinedAuthWitness: { __fake: "authwit" },
  })),
}))

vi.mock("../../src/services/sponsoredTeeOperation.js", async (importActual) => ({
  ...(await importActual<typeof import("../../src/services/sponsoredTeeOperation.js")>()),
  buildSponsoredTeeOperation: vi.fn(async () => ({
    payload: { __fake: "payload" },
    sendOpts: {
      additionalScopes: [INSTANCE_ADDR],
      finalize: { __fake: "finalize" },
      fee: { __fake: "fee" },
    },
  })),
}))

vi.mock("../../src/feePaymentMethod/sponsoredCall.js", async (importActual) => ({
  ...(await importActual<typeof import("../../src/feePaymentMethod/sponsoredCall.js")>()),
  computeIntentsOnlyAuthWitHash: vi.fn(async () => Fr.ZERO),
}))

vi.mock("@aztec/aztec.js/authorization", () => ({
  computeAuthWitMessageHash: vi.fn(async () => Fr.fromString("0xa11ce")),
}))

import type { ClaimSponsorContext } from "../../src/services/claimSponsor.js"
import { PaylinkService } from "../../src/services/PaylinkService.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { buildSponsoredTeeOperation } from "../../src/services/sponsoredTeeOperation.js"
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
    receipt: { txHash: { toString: () => "0xabc" }, blockNumber: 7 },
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
    keys: { __fake: "keys" },
    depositTxHash: undefined,
  }))
  ;(service as any).payoutMeta = vi.fn(async () => [])
  return { service, sendTx }
}

const sponsor: ClaimSponsorContext = {
  fpcAddress: FPC_ADDR,
  fpcArtifact: { __fake: "fpcArtifact" } as any,
  railId: 1,
  gate: "nameClaim",
  policy: { __fake: "policy" } as any,
}

const linkParams = {
  secret: Fr.fromString("0x77"),
  paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
  classId: Fr.fromString("0xc1a55"),
  chainId: 31337,
  fallbackKeyHash: Fr.fromString("0x5"),
  rollupVersion: 1,
}

const ESCROW = EthAddress.fromString(`0x${"5a".repeat(20)}`)
const BROADCAST = { __fake: "broadcast" } as never

describe("claimSponsoredPaylinkToL1 wiring", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("burns to the given recipient and rides the broadcast unsigned", async () => {
    const { service, sendTx } = makeService()

    const result = await service.claimSponsoredPaylinkToL1(
      linkParams,
      ESCROW,
      {
        processorTip: 7n,
        proverTip: 0n,
        teeUnsignedInteractions: [BROADCAST],
        withdrawal: {
          tuple: {
            portal: `0x${"11".repeat(20)}`,
            token: `0x${"22".repeat(20)}`,
            l2Token: TOKEN_ADDR.toString(),
            withdrawalProtocol: "legacy",
          },
        },
      },
      sponsor,
      { operationId: "op-1" },
    )

    expect(result).toEqual({ txHash: "0xabc", blockNumber: 7 })
    expect(claimToL1Spy).toHaveBeenCalledWith(ESCROW, 7n, 0n)
    const args = vi.mocked(buildSponsoredTeeOperation).mock.calls[0]![1]
    expect(args.railId).toBe(sponsor.railId)
    expect(args.policy).toBe(sponsor.policy)
    expect(args.teeUnsignedInteractions).toEqual([BROADCAST])
    expect(args.operations).toMatchObject([
      { kind: "outerCall", interaction: { __fake: "claimToL1Interaction" } },
    ])
    // The escrow note sizes the burn; the finalizer must refuse a note that burns anything else.
    expect(args.expectedWithdrawalAmount).toBe(ESCROW_AMOUNT)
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
        ESCROW,
        { processorTip: 0n, proverTip: 0n, zkProof },
        sponsor,
      ),
    ).rejects.toThrow(/not bound to the withdrawal destination/)
    expect(buildSponsoredTeeOperation).not.toHaveBeenCalled()
  })
})
