// @vitest-environment node
// The release request hashes its selectors in one realm, which jsdom splits.
/**
 * The sponsored batch that requests proven burns' releases again, read back by the ClaimFPC's own
 * ABI, and the finalization data read for a record that keeps none. The session and the sdk are
 * real. The wallet, the L1 client and the read of a burn's recovery events are fakes.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { TxHash } from "@aztec-labs/stdlib/tx"
import {
  WalletError,
  releaseRelay,
  type OwedRelease,
  type RequestableWithdrawal,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import {
  BATCH_FEE_ROOM,
  type ClaimFpcGateWitness,
  type ClaimSponsorContext,
  type ContractService,
  type ObsidionAccount,
  type recoverBurnWithdrawals,
} from "@obsidion/sdk"
import {
  planReleaseRequests,
  recoveredFinalizationData,
} from "@obsidion/wallet-features/flows/withdraw/releaseRequester"
import { concat, getAddress, sha256 } from "viem"
import { afterEach, describe, expect, it } from "vitest"
import { assignReads } from "../../support/fakeReads"
import { closeTestSession } from "../../support/page"
import {
  allowanceReads,
  REGISTERED_RELAY_DEADLINE,
  relayContracts,
  relayedCall,
  relayL1,
  relaySponsor,
  relayWallet,
  sentBatch,
  TX_HASH,
} from "../../support/relayBatches"
import { openTestSession } from "../../support/session"
import { OXIDE_WITHDRAWER, portalDomain } from "../../support/releaseReads"

const PORTAL = getAddress(`0x${"70".repeat(20)}`)
const USER = AztecAddress.fromStringUnsafe(`0x${"0b".repeat(32)}`)
/** Where the burns are released. */
const DEPLOYMENT = {
  oxideWithdrawer: OXIDE_WITHDRAWER,
  domain: portalDomain(PORTAL),
  feeJar: getAddress(`0x${"6a".repeat(20)}`),
}
/** A burn's finalization data: 1,000 DAI to the executor, with the enclave's signature. */
const FINALIZATION_DATA: OwedRelease["finalizationData"] = {
  executor: EthAddress.fromString(`0x${"e0".repeat(20)}`),
  amount: 1_000n * 10n ** 18n,
  proverTip: 0n,
  randomness: new Fr(0xabcdefn),
  withdrawalSignature: { sLo: new Fr(1n), sHi: new Fr(2n), rLo: new Fr(3n), rHi: new Fr(4n) },
  userPayload: Buffer.from("ab".repeat(180), "hex"),
}
const GATE: ClaimFpcGateWitness = {
  kind: "nameClaim",
  nameHash: new Uint8Array(32).fill(0x0d),
  account: new Uint8Array(20).fill(0x0c),
  r: new Fr(5n),
  deadline: new Uint8Array(32).fill(1),
  claimSig: new Uint8Array(64).fill(0x0e),
}
/** The registered rail. */
const RAIL = relaySponsor()

/** The withdrawals `USER`'s recovery events hold of each burn that left `PORTAL`, by burn tx. */
const recoverable = new Map<string, Awaited<ReturnType<typeof recoverBurnWithdrawals>>>()

/** The chain read of a burn's withdrawals, over {@link recoverable}. */
const recover: typeof recoverBurnWithdrawals = async ({ owner, portal, txHash }) =>
  owner.equals(USER) && portal === DEPLOYMENT.domain ? recoverable.get(txHash.toString()) ?? [] : []

/** Burn `n`, proven and unreleased, owed a request as `attempt`. */
const owed = (n: number, attempt: number, over: Partial<WithdrawalRecord> = {}): OwedRelease => ({
  record: {
    localId: `w${n}`,
    recipient: getAddress(`0x${"b0".repeat(20)}`),
    recipientProvenance: "saved-recipient",
    amount: "1000",
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    phase: "finalizing_l1",
    startTime: n,
    l2TxHash: `0x${n.toString(16).padStart(64, "0")}`,
    withdrawalId: `0x${(0xd000 + n).toString(16).padStart(64, "0")}`,
    ...over,
  } as RequestableWithdrawal,
  attempt,
  deployment: DEPLOYMENT,
  finalizationData: FINALIZATION_DATA,
})

/** A signed-in session whose sponsor reads answer `rail`, and the wallet its batches are sent with. */
function open(rail: () => Promise<ClaimSponsorContext> = async () => RAIL) {
  let spendable = RAIL.allowance
  const { wallet, sent } = relayWallet(allowanceReads(() => spendable))
  const session = openTestSession({ sponsors: { context: rail } })
  assignReads(session.page.chain, { l1Client: () => relayL1(PORTAL).client })
  const services = {
    wallet,
    account: { getAddress: () => USER } as unknown as ObsidionAccount,
    contractService: relayContracts as unknown as ContractService,
  }
  return {
    /** Leaves `left` of the account's allowance, in AZTEC base units. */
    leaveAllowance: (left: bigint) => {
      spendable = left
    },
    plan: (burns: OwedRelease[]) => planReleaseRequests(session, services, burns),
    /** Each batch the wallet took, decoded. */
    batches: () => sent.map(sentBatch),
  }
}

afterEach(async () => {
  recoverable.clear()
  await closeTestSession()
})

describe("planReleaseRequests", () => {
  it("requests each burn's release in one batch of relays alone, each waiting on its burn, with more gas for a later attempt", async () => {
    const measured = owed(1, 0, { measuredRelease: "DAI" })
    const again = owed(2, 2, { measuredRelease: "DAI" })
    const unmeasured = owed(3, 1)
    const burns = [measured, again, unmeasured]
    const { plan, batches } = open()

    const batch = (await plan(burns))!

    expect(batch.burns).toEqual(burns)
    expect(batch.requests).toEqual(
      burns.map(() => ({
        requestId: expect.stringMatching(/^0x[0-9a-f]{64}$/),
        deadline: BigInt(REGISTERED_RELAY_DEADLINE),
        maxCost: expect.any(BigInt),
      })),
    )
    expect(new Set(batch.requests.map(({ requestId }) => requestId)).size).toBe(burns.length)
    expect(batches()).toEqual([])

    /** How many batches the wallet had taken when the hash was handed over. */
    const takenAtHash: number[] = []
    await batch.send(async (txHash) => {
      expect(txHash).toBe(TX_HASH)
      takenAtHash.push(batches().length)
    })

    expect(takenAtHash).toEqual([0])
    const [sent, ...more] = batches()
    expect(more).toEqual([])
    expect(sent).toMatchObject({ entrypoint: "sponsor", user: USER.toString() })
    expect(sent!.calls.map(({ name }) => name)).toEqual(["relay", "relay", "relay"])
    const release = await relayedCall(RAIL, releaseRelay(measured).call)
    expect(release.to).toBe(OXIDE_WITHDRAWER.toLowerCase())
    expect(sent!.relays).toEqual([
      {
        ...release,
        gasLimit: RELAY_GAS_LIMITS.WITHDRAWAL_DAI,
        deadline: REGISTERED_RELAY_DEADLINE,
      },
      // Two attempts later: half as much gas again.
      {
        ...release,
        gasLimit: (RELAY_GAS_LIMITS.WITHDRAWAL_DAI * 3n) / 2n,
        deadline: REGISTERED_RELAY_DEADLINE,
      },
      // One attempt later, from the limit of a release nothing measured.
      {
        ...release,
        gasLimit: (RELAY_GAS_LIMITS.WITHDRAWAL_CAP * 5n) / 4n,
        deadline: REGISTERED_RELAY_DEADLINE,
      },
    ])
    // A relayer runs each once its own burn's message is proven.
    const waitsOn = sent!.calls.map(({ args }) => args.params as Record<string, bigint>)
    expect(waitsOn.map((params) => params.precondition_message_tx)).toEqual(
      burns.map(({ record }) => BigInt(record.l2TxHash)),
    )
    expect(waitsOn.map((params) => params.precondition_message)).toEqual(
      burns.map(() => BigInt(releaseRelay(measured).precondition!.message)),
    )
  })

  it("requests the releases the allowance covers together, and none where it covers none", async () => {
    const { leaveAllowance, plan, batches } = open()
    const [large, small] = [owed(1, 0), owed(2, 0, { measuredRelease: "DAI" })]
    const [, cheaper] = (await plan([large, small]))!.requests
    leaveAllowance(BATCH_FEE_ROOM + cheaper!.maxCost)

    const batch = (await plan([large, small]))!
    expect(batch.burns).toEqual([small])
    expect(batch.requests).toHaveLength(1)
    await batch.send(async () => {})
    expect(batches()[0]!.relays).toMatchObject([{ gasLimit: RELAY_GAS_LIMITS.WITHDRAWAL_DAI }])

    leaveAllowance(BATCH_FEE_ROOM)
    expect(await plan([large, small])).toBeUndefined()
  })

  it("never lowers a request's public price to fit what the account has left", async () => {
    const { leaveAllowance, plan } = open()
    const [full] = (await plan([owed(1, 1)]))!.requests

    leaveAllowance(BATCH_FEE_ROOM + full!.maxCost)
    expect((await plan([owed(1, 1)]))!.requests[0]!.maxCost).toBe(full!.maxCost)

    leaveAllowance(BATCH_FEE_ROOM + full!.maxCost - 1n)
    expect(await plan([owed(1, 1)])).toBeUndefined()
  })

  it("opens the allowance with the batch on a rail the account has not subscribed to", async () => {
    const unsubscribed = relaySponsor({ subscribe: { gate: GATE } })
    const { plan, batches } = open(async () => unsubscribed)

    await (await plan([owed(1, 0)]))!.send(async () => {})

    expect(batches()).toMatchObject([{ entrypoint: "subscribe", user: USER.toString() }])
    expect(batches()[0]!.calls.map(({ name }) => name)).toEqual(["relay"])
  })

  it("plans nothing for an account that is not registered", async () => {
    const { plan } = open(async () => {
      throw new WalletError("registration.pending")
    })
    expect(await plan([owed(1, 0)])).toBeUndefined()
  })

  it("fails on any other failure of the rail's read", async () => {
    const failed = new WalletError("unknown")
    const { plan } = open(async () => {
      throw failed
    })
    await expect(plan([owed(1, 0)])).rejects.toBe(failed)
  })
})

describe("recoveredFinalizationData", () => {
  const services = {
    wallet: relayWallet().wallet,
    account: { getAddress: () => USER } as unknown as ObsidionAccount,
  }
  const MESSAGE = new Fr(0x4d5347n)
  const { record } = owed(1, 0)
  const stranger = {
    getAddress: () => AztecAddress.fromStringUnsafe(`0x${"0c".repeat(32)}`),
  } as unknown as ObsidionAccount
  /** The data of a record that keeps none, under the id the portal keeps its withdrawal by. */
  const rebuilt = (
    account = services.account,
    deployment = DEPLOYMENT,
    over: Partial<WithdrawalRecord> = {},
  ) =>
    recoveredFinalizationData(
      { ...services, account },
      {
        record: {
          ...record,
          withdrawalId: sha256(concat([record.l2TxHash, MESSAGE.toString()])),
          ...over,
        },
        deployment,
      },
      recover,
    )
  const held = {
    txHash: TxHash.fromString(record.l2TxHash),
    finalizationData: FINALIZATION_DATA,
    contentHash: Fr.ZERO,
    messageHash: MESSAGE,
    withdrawalIndex: 0,
    messageIndexInTx: 0,
  }
  const another = {
    ...held,
    messageHash: new Fr(0x4d5348n),
    finalizationData: { ...FINALIZATION_DATA, amount: 5n },
  }

  it("reads the record's withdrawal out of the account's recovery events of its burn, by its id", async () => {
    recoverable.set(record.l2TxHash, [another, held])
    expect(await rebuilt()).toBe(FINALIZATION_DATA)
  })

  it("reads the events of the account that made a rebuilt burn, once a rotation moved this one", async () => {
    recoverable.set(record.l2TxHash, [held])
    expect(await rebuilt(stranger, DEPLOYMENT, { rebuilt: true, owner: USER.toString() })).toBe(
      FINALIZATION_DATA,
    )
  })

  it.each([
    ["hold none of the burn yet", () => rebuilt()],
    [
      "hold another withdrawal of the burn only",
      () => {
        recoverable.set(record.l2TxHash, [another])
        return rebuilt()
      },
    ],
    [
      "are another account's",
      () => {
        recoverable.set(record.l2TxHash, [held])
        return rebuilt(stranger)
      },
    ],
    [
      "are of another portal's token",
      () => {
        recoverable.set(record.l2TxHash, [held])
        return rebuilt(services.account, { ...DEPLOYMENT, domain: portalDomain(DEPLOYMENT.feeJar) })
      },
    ],
  ])("reads nothing while the events %s", async (_, read) => {
    expect(await read()).toBeUndefined()
  })
})
