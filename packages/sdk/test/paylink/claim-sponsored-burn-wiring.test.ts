/**
 * Wiring guard for `claimSponsoredPaylink` with a same-batch registration burn: the burn's release
 * broadcast is built for the burn's tuple and reaches `buildSponsoredTeeOperation` as the batch's
 * TEE-unsigned rider, in the same tx as the burn, whichever option carries the burn and whichever
 * flavor claims. A claim without a burn carries no rider. Everything past interaction building is
 * stubbed; the ClaimFPC sandbox suite proves the real batch.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { EthAddress } from "@aztec/aztec.js/addresses"
import type { OxideEnvTuple } from "@obsidion/core/types"

const INSTANCE_ADDR = AztecAddress.fromBigIntUnsafe(33n)
const USER_ADDR = AztecAddress.fromBigIntUnsafe(11n)
const TOKEN_ADDR = AztecAddress.fromBigIntUnsafe(44n)
const FPC_ADDR = AztecAddress.fromBigIntUnsafe(55n)

const { claimSpy, withdrawSpy, broadcastsSpy, BROADCAST, fpcArtifact } = vi.hoisted(() => {
  const BROADCAST = { __fake: "broadcast" }
  return {
    claimSpy: vi.fn(() => ({ __fake: "claimInteraction" })),
    withdrawSpy: vi.fn(() => ({ with: () => ({ __fake: "withdrawInteraction" }) })),
    broadcastsSpy: vi.fn(async () => [BROADCAST]),
    BROADCAST,
    /** An FPC generation's artifact, as far as the batch builder reads it: its call width. */
    fpcArtifact: (width: number) => ({
      functions: [
        {
          name: "sponsor",
          parameters: [{ name: "calls", type: { kind: "array", length: width } }],
        },
      ],
    }),
  }
})

vi.mock("@aztec/aztec.js/contracts", async (importActual) => {
  const actual = await importActual<typeof import("@aztec/aztec.js/contracts")>()
  return {
    ...actual,
    Contract: {
      ...(actual.Contract as object),
      at: vi.fn(() => ({ address: INSTANCE_ADDR, methods: { claim: claimSpy } })),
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

vi.mock("../../src/services/withdrawalBroadcasts.js", () => ({
  withdrawalBroadcasts: broadcastsSpy,
}))

vi.mock("../../src/feePaymentMethod/sponsoredCall.js", async (importActual) => ({
  ...(await importActual<typeof import("../../src/feePaymentMethod/sponsoredCall.js")>()),
  computeIntentsOnlyAuthWitHash: vi.fn(async () => Fr.ZERO),
}))

vi.mock("@aztec/aztec.js/authorization", () => ({
  computeAuthWitMessageHash: vi.fn(async () => Fr.fromString("0xa11ce")),
}))

import type { ClaimSponsorContext } from "../../src/services/claimSponsor.js"
import { authorizeSponsoredBatch, registerSponsorFpc } from "../../src/services/claimSponsor.js"
import { PaylinkService } from "../../src/services/PaylinkService.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { buildSponsoredTeeOperation } from "../../src/services/sponsoredTeeOperation.js"
import { DEFAULT_CONTRACTS, ZKJWT_PUBLIC_INPUT_COUNT } from "@obsidion/core/constants"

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
    getTokenContract: vi.fn(async () => ({
      address: TOKEN_ADDR,
      methods: { withdraw: withdrawSpy },
      // The withdraw op's default `meta` is sized off the artifact.
      artifact: {
        functions: [
          { name: "withdraw", parameters: [{ name: "meta", type: { kind: "array", length: 2 } }] },
        ],
      },
    })),
  }
  const contractService = { getArtifactForContract: vi.fn(async () => ({ __fake: "artifact" })) }
  const service = new PaylinkService(
    wallet,
    makeAccount(),
    tokenService,
    contractService as any,
    undefined,
    { __fake: "teeSigner" } as any,
  )
  ;(service as any).reconstructPaylinkContract = vi.fn(async () => ({
    contract: { methods: { claim: claimSpy } },
    instance: {
      address: INSTANCE_ADDR,
      initializationHash: Fr.ZERO,
      publicKeys: { __fake: "publicKeys" },
    },
    keys: { __fake: "keys" },
    depositTxHash: undefined,
  }))
  ;(service as any).payoutMeta = vi.fn(async () => [])
  return { service, sendTx, wallet, contractService }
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

const SIPA = EthAddress.fromString(`0x${"5a".repeat(20)}`)
const tuple = {
  portal: `0x${"11".repeat(20)}`,
  token: `0x${"22".repeat(20)}`,
  l2Token: TOKEN_ADDR.toString(),
  pool: `0x${"33".repeat(20)}`,
  withdrawalSubsidyManager: `0x${"44".repeat(20)}`,
  l2SipaBroadcaster: AztecAddress.fromBigIntUnsafe(66n).toString(),
  withdrawalProtocol: "l1-operation",
} as OxideEnvTuple
const burn = {
  l1Recipient: SIPA,
  amount: 1_810_000_000_000_000_000n,
  processorTip: 100_000_000_000_000_000n,
  proverTip: 10n ** 18n,
  withdrawal: { tuple },
}

/** The zkJWT proof shape the email claim checks before building, bound to the claiming account. */
const emailProof = {
  vkey: ["0x01"],
  proof: ["0x01"],
  public_inputs: [
    USER_ADDR.toField().toString(),
    ...Array.from({ length: ZKJWT_PUBLIC_INPUT_COUNT - 1 }, () => "0x00"),
  ],
}

describe("claimSponsoredPaylink with a same-batch registration burn", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.each([
    { carrier: "withdraw", flavor: "direct" },
    { carrier: "voucher.withdraw", flavor: "direct" },
    { carrier: "withdraw", flavor: "email" },
    { carrier: "voucher.withdraw", flavor: "email" },
  ])(
    "rides the burn's release broadcast beside it ($flavor, $carrier)",
    async ({ carrier, flavor }) => {
      const { service, wallet, contractService } = makeService()
      const email = flavor === "email"
      if (email) (service as any).prepareClaimInputs = vi.fn(async () => ({ zkProof: emailProof }))

      const txHash = await service.claimSponsoredPaylink(
        email ? { ...linkParams, paylinkType: DEFAULT_CONTRACTS.paylinkEmail } : linkParams,
        sponsor,
        {
          operationId: "op-1",
          ...(email ? { zkProof: emailProof } : {}),
          ...(carrier === "withdraw"
            ? { withdraw: burn }
            : { voucher: { railId: sponsor.railId, withdraw: burn } }),
        },
      )

      expect(txHash).toBe("0xabc")
      // The broadcast is built for the burn: its token, its recipient and the tuple it names.
      expect(broadcastsSpy).toHaveBeenCalledTimes(1)
      expect(broadcastsSpy).toHaveBeenCalledWith(wallet, contractService, TOKEN_ADDR, SIPA, {
        tuple,
      })
      const args = vi.mocked(buildSponsoredTeeOperation).mock.calls[0]![1]
      expect(args.teeUnsignedInteractions).toEqual([BROADCAST])
      expect(args.operations).toMatchObject([
        { kind: "outerCall", interaction: { __fake: "claimInteraction" } },
        { kind: "withdraw", from: USER_ADDR, l1Recipient: SIPA, amount: burn.amount },
      ])
      expect(args.operationClassWitnesses).toEqual([{ __fake: "classWitness" }, undefined])
      // The finalizer refuses a batch that burns anything but the slice.
      expect(args.expectedWithdrawalAmount).toBe(burn.amount)
      // The escrow pays only for a voucher claim; the account always authorizes.
      expect(args.user).toEqual(carrier === "withdraw" ? USER_ADDR : INSTANCE_ADDR)
      expect(args.intentsAccount).toEqual(USER_ADDR)
    },
  )

  it("carries no rider and no burn guard when the claim burns nothing", async () => {
    const { service } = makeService()
    await service.claimSponsoredPaylink(linkParams, sponsor, {
      voucher: { railId: sponsor.railId },
    })
    expect(broadcastsSpy).not.toHaveBeenCalled()
    const args = vi.mocked(buildSponsoredTeeOperation).mock.calls[0]![1]
    expect(args.teeUnsignedInteractions).toBeUndefined()
    expect(args.expectedWithdrawalAmount).toBeUndefined()
    expect(args.operations).toHaveLength(1)
  })

  it("refuses a burn the sponsor's generation cannot carry before the passkey signs", async () => {
    vi.mocked(registerSponsorFpc).mockResolvedValueOnce(fpcArtifact(4) as never)
    const { service, sendTx } = makeService()
    await expect(
      service.claimSponsoredPaylink(linkParams, sponsor, {
        voucher: { railId: sponsor.railId, withdraw: burn },
      }),
    ).rejects.toThrow(/5 calls.*dispatches at most 4/)
    // The broadcast was built (that is what sizes the batch); nothing was signed, built or sent.
    expect(broadcastsSpy).toHaveBeenCalledTimes(1)
    expect(authorizeSponsoredBatch).not.toHaveBeenCalled()
    expect(buildSponsoredTeeOperation).not.toHaveBeenCalled()
    expect(sendTx).not.toHaveBeenCalled()
  })

  it("lets the deployment decide the shape: a legacy tuple rides no broadcast", async () => {
    broadcastsSpy.mockResolvedValueOnce([])
    const { service } = makeService()
    await service.claimSponsoredPaylink(linkParams, sponsor, {
      withdraw: { ...burn, withdrawal: { tuple: { ...tuple, withdrawalProtocol: "legacy" } } },
    })
    const args = vi.mocked(buildSponsoredTeeOperation).mock.calls[0]![1]
    expect(args.teeUnsignedInteractions).toEqual([])
    expect(args.operations).toHaveLength(2)
  })
})
