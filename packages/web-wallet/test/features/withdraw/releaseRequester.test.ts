// @vitest-environment node
// The release request hashes its selectors in one realm, which jsdom splits.
/**
 * The sponsored batch that requests a proven burn's release again, read back by the ClaimFPC's own
 * ABI, the Operation it is sent as, and the finalization data read for a record that keeps none. The
 * session, its Task and the sdk are real. The wallet, the L1 client and the read of a burn's
 * recovery events are fakes.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { TxExecutionResult, TxHash, TxStatus } from "@aztec-labs/stdlib/tx"
import { createPace } from "@obsidion/core/cadence"
import {
  WalletError,
  fixed,
  holdsSubscription,
  memoryBackend,
  memoryStore,
  openDatabase,
  provingBusy,
  releaseRelay,
  releaseRequests,
  reorg,
  startRuntime,
  task,
  type Runtime,
  type Task,
  type OwedRelease,
  type RequestableWithdrawal,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import {
  BATCH_FEE_ROOM,
  RELAY_EXPIRY_MARGIN_MS,
  type ClaimFpcGateWitness,
  type ClaimSponsorContext,
  type ContractService,
  type ObsidionAccount,
  type recoverBurnWithdrawals,
} from "@obsidion/sdk"
import {
  planReleaseRequest,
  recoveredFinalizationData,
} from "@obsidion/wallet-features/flows/withdraw/releaseRequester"
import { concat, getAddress, sha256 } from "viem"
import { afterEach, describe, expect, it } from "vitest"
import { assignReads } from "../../support/fakeReads"
import { closeTestSession } from "../../support/page"
import {
  allowanceReads,
  CHAIN_NOW,
  REGISTERED_RELAY_DEADLINE,
  relayContracts,
  relayedCall,
  l1Reads,
  relayL1,
  relaySponsor,
  relayWallet,
  sentBatch,
  TX_HASH,
  type SentBatchInput,
} from "../../support/relayBatches"
import { openTestSession } from "../../support/session"
import { sendLikeTheWallet, type WalletSendOptions } from "../../support/submitBoundary"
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
const owed = (
  n: number,
  attempt: number,
  over: Partial<WithdrawalRecord> = {},
  finalizationData = FINALIZATION_DATA,
): OwedRelease => ({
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
  finalizationData,
})

/** A signed-in session whose sponsor reads answer `rail`, and the wallet its batches are sent with. */
function open(rail: () => Promise<ClaimSponsorContext> = async () => RAIL) {
  let spendable = RAIL.allowance
  const { wallet, sent } = relayWallet(allowanceReads(() => spendable))
  const session = openTestSession({ sponsors: { context: rail } })
  assignReads(session.page.chain, l1Reads(relayL1(PORTAL).client))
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
    plan: (burns: OwedRelease[]) => planReleaseRequest(session, services, burns),
    /** Each batch the wallet took, decoded. */
    batches: () => sent.map(sentBatch),
  }
}

afterEach(async () => {
  recoverable.clear()
  await closeTestSession()
})

describe("planReleaseRequest", () => {
  it.each([
    [
      "with the gas its release was measured at",
      owed(1, 0, { measuredRelease: "DAI" }),
      RELAY_GAS_LIMITS.WITHDRAWAL_DAI,
    ],
    [
      "with half as much gas again two attempts later",
      owed(2, 2, { measuredRelease: "DAI" }),
      (RELAY_GAS_LIMITS.WITHDRAWAL_DAI * 3n) / 2n,
    ],
    [
      "from the cap one attempt later where nothing measured its release",
      owed(3, 1),
      (RELAY_GAS_LIMITS.WITHDRAWAL_CAP * 5n) / 4n,
    ],
  ])(
    "requests a burn's release in a batch that holds nothing else and waits on the burn, %s",
    async (_, burn, gasLimit) => {
      const { plan, batches } = open()

      // The allowance covers both burns.
      const batch = (await plan([burn, owed(4, 0)]))!

      expect(batch.burn).toBe(burn)
      expect(batch.request).toEqual({
        requestId: expect.stringMatching(/^0x[0-9a-f]{64}$/),
        deadline: BigInt(REGISTERED_RELAY_DEADLINE),
        maxCost: expect.any(BigInt),
      })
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
      expect(sent).toMatchObject({
        entrypoint: "sponsor",
        user: USER.toString(),
        charge: batch.request.maxCost,
      })
      expect(sent!.calls.map(({ name }) => name)).toEqual(["relay"])
      const { call, precondition } = releaseRelay(burn)
      const release = await relayedCall(RAIL, call)
      expect(release.to).toBe(OXIDE_WITHDRAWER.toLowerCase())
      expect(sent!.relays).toEqual([{ ...release, gasLimit, deadline: REGISTERED_RELAY_DEADLINE }])
      // A relayer runs it once the burn's own message is proven.
      expect(sent!.calls[0]!.args.params).toMatchObject({
        precondition_message_tx: BigInt(burn.record.l2TxHash),
        precondition_message: BigInt(precondition!.message),
      })
    },
  )

  it("requests the first burn the allowance covers, and none where it covers none", async () => {
    const { leaveAllowance, plan, batches } = open()
    const [large, small] = [owed(1, 0), owed(2, 0, { measuredRelease: "DAI" })]
    expect((await plan([large, small]))!.burn).toBe(large)
    const { request: cheaper } = (await plan([small]))!
    leaveAllowance(BATCH_FEE_ROOM + cheaper.maxCost)

    const batch = (await plan([large, small]))!
    expect(batch.burn).toBe(small)
    await batch.send(async () => {})
    expect(batches()[0]!.relays).toMatchObject([{ gasLimit: RELAY_GAS_LIMITS.WITHDRAWAL_DAI }])

    leaveAllowance(BATCH_FEE_ROOM)
    expect(await plan([large, small])).toBeUndefined()
  })

  it("never lowers a request's public price to fit what the account has left", async () => {
    const { leaveAllowance, plan } = open()
    const { maxCost } = (await plan([owed(1, 1)]))!.request

    leaveAllowance(BATCH_FEE_ROOM + maxCost)
    expect((await plan([owed(1, 1)]))!.request.maxCost).toBe(maxCost)

    leaveAllowance(BATCH_FEE_ROOM + maxCost - 1n)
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

describe("a batch's Operation", () => {
  /** When the burn's own request has expired, and a batch's, made now, can still run. */
  const NOW = (REGISTERED_RELAY_DEADLINE - 3_600) * 1000
  const OWN_REQUEST = {
    requestId: `0x${"0e".repeat(32)}`,
    deadline: (NOW - RELAY_EXPIRY_MARGIN_MS) / 1000 - 1,
    attempt: 0,
  } as const
  const PENDING = { status: TxStatus.PENDING }
  const DROPPED = { status: TxStatus.DROPPED }
  const INCLUDED = {
    status: TxStatus.PROPOSED,
    blockNumber: 7,
    executionResult: TxExecutionResult.SUCCESS,
  }
  const WAIT_ENDED = new WalletError("timeout")
  const runtimes: Runtime[] = []
  afterEach(() => {
    for (const runtime of runtimes.splice(0)) runtime.stop()
  })

  /** Burn `n`, whose own request expired. */
  const expired = (n: number, finalizationData = FINALIZATION_DATA) =>
    owed(
      n,
      1,
      {
        startTime: NOW - 86_400_000 + n,
        relay: { ...OWN_REQUEST, requestId: `0x${n.toString(16).padStart(64, "e")}` },
      },
      finalizationData,
    )

  /** The session's Task over burns whose requests expired, sending as `node` takes each batch. */
  async function start(node: () => void, { rail = RAIL, burns = [expired(1)] } = {}) {
    const chain = { receipt: PENDING as { status: TxStatus }, allowance: true, blocks: 0n }
    const reads = {
      getTxReceipt: async () => chain.receipt,
      // The chain makes a block between two reads of its time.
      getBlockData: async () => ({
        header: { globalVariables: { timestamp: CHAIN_NOW + 72n * chain.blocks++ } },
      }),
    }
    const operationIds: string[] = []
    const sent: SentBatchInput[] = []
    const pxe = allowanceReads()
    const { wallet } = relayWallet({
      executeUtility: async (call: { name: string }) =>
        call.name === "has_allowance" && !chain.allowance
          ? { ...(await pxe.executeUtility(call)), result: [Fr.ZERO] }
          : pxe.executeUtility(call),
      node: { ...relayWallet().wallet.node, ...reads },
      advance: async () => {},
      sendTx: async (payload: SentBatchInput["payload"], options: WalletSendOptions) => {
        sent.push({ payload, options: { ...options } })
        operationIds.push(options.operationId!)
        await sendLikeTheWallet(options, TX_HASH, node)
      },
    })
    const session = openTestSession({ sponsors: { context: async () => rail } })
    assignReads(session.page.chain, l1Reads(relayL1(PORTAL).client))
    const account = { getAddress: () => USER } as unknown as ObsidionAccount
    const contractService = relayContracts as unknown as ContractService
    await session.withdrawals.ready
    for (const { record } of burns)
      await session.withdrawals.create({ ...record, networkId: "0xnet" })
    const requests = releaseRequests({
      needs: { wallet: fixed("wallet", wallet) },
      db: session.db,
      store: session.withdrawals,
      operations: session.operations,
      rails: async () => ({
        finalizationReader: { isSpent: async () => false } as never,
        deployment: { portal: PORTAL, l2Token: "" },
        readerForDeployment: undefined,
      }),
      releaseDeployment: async () => DEPLOYMENT,
      l1: () => ({ getBlock: async () => ({ timestamp: BigInt(NOW / 1000) } as never) }),
      recoveredData: async (_, { record }) =>
        burns.find((burn) => burn.record.localId === record.localId)!.finalizationData,
      busy: () => provingBusy(session.page.prover.state.get()),
      plan: (_, burns) => planReleaseRequest(session, { wallet, account, contractService }, burns),
      now: () => NOW,
    })
    const reorgs = reorg({
      wallet: fixed("wallet", wallet),
      transfers: session.transfers,
      withdrawals: session.withdrawals,
      operations: session.operations,
      broadcasts: undefined,
      tracker: task("tracker", { needs: {}, every: "once", run: async () => {} }),
      now: () => NOW,
    })
    const runtimeOf = (of: Task) => {
      const runtime = startRuntime([of], {
        db: openDatabase(memoryBackend()),
        milestones: { after: async () => true, reached: () => true },
        visible: memoryStore(true).readonly,
        pace: createPace(),
        now: () => NOW,
        sinceLoad: () => performance.now(),
      })
      runtimes.push(runtime)
      return runtime
    }
    const runtime = runtimeOf(requests)
    return {
      chain,
      /** Whether the next sponsored batch counts on an open allowance. */
      subscribed: () => holdsSubscription({ session, wallet }, rail, account),
      /** A prune drops the batch and the allowance it opened, and the reorg pass sees it. */
      prune: async () => {
        Object.assign(chain, { receipt: DROPPED, allowance: false })
        await runtimeOf(reorgs).wake(reorgs)
      },
      /** The Operation each batch was sent as. */
      operationIds,
      /** Each batch the wallet took, decoded. */
      batches: () => sent.map(sentBatch),
      pass: () => runtime.wake(requests),
      /** The chain answers `receipt`, and the session settles its Operations from it. */
      settle: async (receipt: { status: TxStatus }) => {
        chain.receipt = receipt
        await session.operations.resolveSent(wallet.node)
      },
      operation: (at: number) => session.operations.get(operationIds[at]!),
      relay: async (n = 1) => (await session.withdrawals.get(`w${n}`))!.relay,
    }
  }

  it("is a background one, which the request names, and settles once the batch is mined", async () => {
    const r = await start(() => {})
    await r.pass()
    expect(r.operationIds).toHaveLength(1)
    const operation = await r.operation(0)
    expect(operation).toMatchObject({ background: true, state: "settled", txHash: TX_HASH })
    // A resumable one is neither settled from the chain nor reopened by the reorg pass.
    expect(operation?.resumable).toBeFalsy()
    expect(await r.relay()).toMatchObject({ attempt: 1, operationId: r.operationIds[0] })
  })

  it("stays sent when the wait for the batch ends, and nothing is asked twice while it may land", async () => {
    const r = await start(() => {
      throw WAIT_ENDED
    })
    await r.pass()
    expect(await r.operation(0)).toMatchObject({ state: "sent", txHash: TX_HASH })
    await r.pass()
    expect(r.operationIds).toHaveLength(1)

    await r.settle(INCLUDED)
    expect(await r.operation(0)).toMatchObject({ state: "settled" })
    await r.pass()
    expect(r.operationIds).toHaveLength(1)
  })

  it("fails once the chain drops the batch, and the same attempt is asked again", async () => {
    let batches = 0
    const r = await start(() => {
      if (++batches === 1) throw WAIT_ENDED
    })
    await r.pass()
    await r.settle(DROPPED)
    expect(await r.operation(0)).toMatchObject({ state: "failed" })
    await r.pass()
    expect(new Set(r.operationIds).size).toBe(2)
    expect(await r.relay()).toMatchObject({ attempt: 1, operationId: r.operationIds[1] })
  })

  it("links its burn to no other: each batch names one alone, with a salt, a deadline and a request id of its own", async () => {
    const burns = [1, 2].map((n) =>
      expired(n, { ...FINALIZATION_DATA, amount: BigInt(n) * 10n ** 18n }),
    )
    const r = await start(() => {}, { burns })
    for (let i = 0; i <= burns.length; i++) await r.pass()

    expect(r.batches().map(({ calls }) => calls.map(({ name }) => name))).toEqual([
      ["relay"],
      ["relay"],
    ])
    const params = r.batches().map(({ calls }) => calls[0]!.args.params as Record<string, unknown>)
    for (const [i, burn] of burns.entries()) {
      const { call, precondition } = releaseRelay(burn)
      expect(r.batches()[i]!.relays).toMatchObject([await relayedCall(RAIL, call)])
      expect(params[i]).toMatchObject({
        precondition_message_tx: BigInt(burn.record.l2TxHash),
        precondition_message: BigInt(precondition!.message),
      })
    }
    // They share the L1 function, its gas limit and a price at the same L1 fees.
    const [one, other] = params
    expect(Object.keys(one!).filter((field) => one![field] === other![field])).toEqual([
      "target",
      "selector",
      "args_len",
      "gas_limit",
      "max_aztec_per_gas",
      "max_priority_aztec_per_gas",
      "relay_tip",
      "latency_tip",
      "latency_deadline",
    ])
    const [first, second] = await Promise.all([r.relay(1), r.relay(2)])
    expect(first!.requestId).not.toBe(second!.requestId)
  })

  const OPENING = relaySponsor({ subscribe: { gate: GATE } })

  it("opens the allowance again once a prune drops the batch that opened it", async () => {
    const r = await start(() => {}, { rail: OPENING })
    await r.pass()
    expect(await r.operation(0)).toMatchObject({ state: "settled" })
    expect(await r.subscribed()).toBe(true)
    await r.prune()
    expect(await r.subscribed()).toBe(false)
  })

  it("opens the allowance again once its batch drops before its Operation settled", async () => {
    const r = await start(
      () => {
        throw WAIT_ENDED
      },
      { rail: OPENING },
    )
    await r.pass()
    // The PXE holds the note of the batch in its block.
    expect(await r.subscribed()).toBe(true)
    r.chain.allowance = false
    await r.settle(DROPPED)
    expect(await r.subscribed()).toBe(false)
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
