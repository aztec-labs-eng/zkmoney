/**
 * The whole life of a withdrawal that sends L1 several equal messages, on a light node: the sdk burns
 * it in one sponsored transaction, front-core's record and tracker follow it, and L1 releases its
 * messages one at a time. No relayer runs, so only the test's own L1 key releases any. A device with
 * nothing but the account's keys then rebuilds the same withdrawal.
 */
import { beforeAll, afterAll, describe, expect, it } from "vitest"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxHash } from "@aztec-labs/stdlib/tx"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  buildWithdrawFinalizationCall,
  createWithdrawEventSource,
  EcdsaK256AlphaAuthProvider,
  fetchWithdrawalIds,
  nextOperationId,
  readWithdrawalExecutor,
  TokenService,
  type BurnFinalizationSource,
  type ClaimSponsorContext,
  type ObsidionAccount,
} from "@obsidion/sdk"
import { erc20Abi, formatUnits, getAddress, keccak256, toBytes, type Address, type Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  TEST_RAIL_REGISTERED,
} from "../../../sdk/test/utils/claimFpc/claimFpcFixture.js"
import { additionalWallet } from "../../../sdk/test/utils/helper.js"
import {
  setupOxideTokenSandbox,
  type OxideTokenSandbox,
} from "../../../sdk/test/utils/oxide/oxideTokenSandbox.js"
import type { WithdrawalRecord } from "../../src/core/services/bridge/types"
import { receivedFigure, withdrawalAmounts } from "../../src/core/services/bridge/withdrawalAmounts"
import {
  canSelfFinalizeWithdrawal,
  releaseTarget,
  WITHDRAWAL_DELAYED_THRESHOLD_MS,
} from "../../src/core/services/bridge/withdrawalPhases"
import { rebuildWithdrawals } from "../../src/core/services/bridge/withdrawalRescan"
import { createOperations } from "../../src/engine/operations/operations"
import { createProver } from "../../src/engine/runtime/prover"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { trackerRails } from "../../src/engine/withdrawals/executorReads"
import { readReleases } from "../../src/engine/withdrawals/releaseReads"
import {
  withdrawalMessages,
  type ManualRelease,
} from "../../src/engine/withdrawals/withdrawalMessage"
import { burnSeen } from "../../src/engine/withdrawals/withdrawalMessageEvents"
import { plannedWithdrawalRecord } from "../../src/engine/withdrawals/withdrawalRecord"
import { createWithdrawals, newWithdrawalLocalId } from "../../src/engine/withdrawals/withdrawals"
import {
  trackWithdrawalSubmission,
  withdrawalStepper,
  type TrackerRails,
} from "../../src/engine/withdrawals/withdrawalTracker"

/** Messages the withdrawal is sent as. */
const COUNT = 4
/** The first message's prover tip. The others offer none, so they differ in nothing they pay. */
const PROVER_TIP = 1n
const now = () => Date.now()

const idsOf = (record: WithdrawalRecord) =>
  withdrawalMessages(record).map(({ withdrawalId }) => withdrawalId)
const releasedIdsOf = (record: WithdrawalRecord) =>
  withdrawalMessages(record).flatMap((m) => (m.released ? [m.withdrawalId] : []))

/** What a withdrawal is on every device: its terms, and each message by its ID. */
const factsOf = (record: WithdrawalRecord) => {
  const { l2TxHash, networkId, recipient, phase } = record
  const { portal, l2Token, executor } = record.deployment!
  const deployment = { portal: getAddress(portal), l2Token, executor: getAddress(executor!) }
  const { amount, rawAmount, withdrawalFee, relayerTip, proverTip } = record
  return {
    ...{ l2TxHash, networkId, recipient, deployment, phase },
    ...{ amount, rawAmount, withdrawalFee, relayerTip, proverTip },
    received: receivedFigure(record),
    messages: Object.fromEntries(
      withdrawalMessages(record).map(({ manualRelease: _, ...m }) => [m.withdrawalId, m]),
    ),
  }
}

describe("a withdrawal of several equal messages (light node)", () => {
  let sandbox: OxideTokenSandbox
  let l1: OxideTokenSandbox["oxideStack"]["publicClient"]
  let tuple: OxideEnvTuple
  let l2Token: AztecAddress
  let rails: TrackerRails
  let secret: Fr
  let auth: EcdsaK256AlphaAuthProvider
  let account: ObsidionAccount
  let sponsor: ClaimSponsorContext
  /** The most one message may carry, as the portal enforces it: what each of the messages takes. */
  let cap: bigint
  let symbol: string
  const recipient = privateKeyToAccount(generatePrivateKey()).address

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox()
    const { wallet, accounts, oxideStack } = sandbox
    l1 = oxideStack.publicClient
    tuple = sandbox.withdrawal.tuple as OxideEnvTuple
    l2Token = AztecAddress.fromStringUnsafe(tuple.l2Token)
    rails = trackerRails(l1, tuple, undefined, undefined)!
    cap = await oxideStack.l1Deployment.portal.getTxAmountCap()
    symbol = await l1.readContract({
      address: tuple.token as Address,
      abi: erc20Abi,
      functionName: "symbol",
    })

    secret = Fr.random()
    auth = new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer())
    account = await wallet.createObsidionAccount(secret, auth)
    for (let i = 0; i < COUNT; i++)
      await sandbox.fundPrivateBalance({ recipient: account.getAddress(), amount: cap })

    const fpc = await setupClaimFPC(
      wallet,
      accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec()]),
    )
    const { railId, gate, policy } = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    const name = toBytes(keccak256(toBytes(account.getAddress().toString())))
    const { witness } = await makeNameClaimWitness(account.getAddress(), name, generatePrivateKey())
    const { fpcAddress, fpcArtifact } = fpc
    const subscribe = { gate: nameClaimGate(witness) }
    sponsor = { fpcAddress, fpcArtifact, railId, gate, policy, subscribe }
  })

  afterAll(async () => {
    await sandbox?.wallet.stop()
  })

  /** A device's withdrawals, as `backend` keeps them, and the tracker over them. */
  const deviceOn = (backend = memoryBackend()) => {
    const db = openDatabase(backend)
    const store = createWithdrawals({ db, now })
    const operations = createOperations({ db, now })
    const pass = withdrawalStepper(
      store,
      { ...rails, db, node: sandbox.node, live: operations.live },
      now,
    )
    const only = async () => {
      const records = await store.all()
      expect(records).toHaveLength(1)
      return records[0]!
    }
    return {
      db,
      store,
      operations,
      only,
      /** The device's one withdrawal after a pass of its tracker. */
      async tracked() {
        await pass()
        return only()
      },
    }
  }
  type Device = ReturnType<typeof deviceOn>

  /** Withdraws as the wallet does: recorded once the account signed, stamped before the node has it. */
  const withdraw = async ({ db, store, operations }: Device) => {
    const messages = Array.from({ length: COUNT }, (_, i) => ({
      amount: cap,
      proverTip: i === 0 ? PROVER_TIP : 0n,
    }))
    const total = BigInt(COUNT) * cap
    const settlement = await sandbox.tokenService.withdrawalSettlement(sandbox.withdrawal)
    const { executor, relayerTip } = settlement
    const operationId = nextOperationId("withdraw")
    const localId = newWithdrawalLocalId(now())
    await operations.begin({ operationId, flow: "withdraw", summary: "a withdrawal" })
    const { progress } = createProver({ now })
    const own = { db, operations }
    const submission = trackWithdrawalSubmission(progress, store, localId, operationId, own)
    const burn = {
      localId,
      operationId,
      networkId: sandbox.wallet.networkId,
      phase: "submitting",
      startTime: now(),
      recipient,
      recipientProvenance: "saved-recipient",
      amount: formatUnits(total, sandbox.tokenDecimals),
      rawAmount: total.toString(),
      withdrawalFee: (BigInt(COUNT) * executor.fee).toString(),
      relayerTip: (BigInt(COUNT) * relayerTip).toString(),
      proverTip: PROVER_TIP.toString(),
      tokenSymbol: symbol,
      tokenDecimals: sandbox.tokenDecimals,
      deployment: {
        portal: tuple.portal as Hex,
        l2Token: tuple.l2Token,
        executor: tuple.stablecoinWithdrawalExecutor as Hex,
      },
    } as const
    try {
      const result = await sandbox.tokenService.exitMessagesToL1Sponsored(
        EthAddress.fromString(recipient),
        messages,
        sponsor,
        {
          operationId,
          userAccount: account,
          settlement,
          onAuthorized: async () => {
            const amounts = messages.map(({ amount }) => amount)
            await store.create(plannedWithdrawalRecord(burn, amounts))
          },
          onTxHash: async (hash, tx) => {
            await submission.stamp(hash, tx)
            const stamped = (await store.get(localId))!
            expect(stamped.l2TxHash).toBe(hash)
            expect(idsOf(stamped)).toEqual(tx.withdrawals!.map((m) => m.withdrawalId))
            expect(await sandbox.node.getTxByHash(TxHash.fromString(hash))).toBeUndefined()
          },
        },
      )
      await store.apply(localId, {
        type: "mined",
        l2TxHash: result.txHash,
        blockNumber: result.blockNumber,
        reorgEpoch: (await submission.seen()).reorgEpoch,
        rawAmount: burn.rawAmount,
        relayerTip: burn.relayerTip,
      })
    } finally {
      submission.stop()
      operations.release(operationId)
    }
  }

  const received = () =>
    l1.readContract({
      address: tuple.token as Address,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [recipient],
    })

  /** Releases the message of `record`'s burn that `source` names, and says what it paid. */
  const release = async (
    { l2TxHash, deployment }: WithdrawalRecord,
    source: BurnFinalizationSource,
    onSent?: (hash: Hex) => Promise<void>,
  ) => {
    const { relayerWallet } = sandbox.oxideStack
    const sender = relayerWallet.account!
    const { to, data, withdrawalId } = await buildWithdrawFinalizationCall(
      {
        node: sandbox.node,
        wallet: sandbox.wallet,
        signer: sandbox.teeSigner,
        portal: sandbox.portalDomain,
        executor: deployment!.executor!,
        l1,
      },
      { ...source, burnTxHash: l2TxHash!, tipRecipient: sender.address },
    )
    const before = await received()
    // The bare estimate leaves the executor's subsidy call short of gas.
    const gas = ((await l1.estimateGas({ account: sender, to, data })) * 120n) / 100n
    const hash = await relayerWallet.sendTransaction({
      account: sender,
      chain: foundry,
      to,
      data,
      gas,
    })
    await onSent?.(hash)
    const { status } = await l1.waitForTransactionReceipt({ hash })
    expect(status).toBe("success")
    return { withdrawalId, hash, payout: (await received()) - before }
  }
  type Released = Awaited<ReturnType<typeof release>>

  /** The outcome of a message whose release `tx` paid the recipient. */
  const paidBy = (tx: Released) =>
    expect.objectContaining({
      kind: "paid",
      beneficiary: recipient,
      payout: tx.payout.toString(),
      l1TxHash: tx.hash,
    })

  /** What a new device of the account rebuilds from chain, in its own PXE and an empty database. */
  const rebuiltOn = async (wallet: OxideTokenSandbox["wallet"]) => {
    const restored = await wallet.createObsidionAccount(secret, auth)
    const tokens = await TokenService.create(wallet, restored, l2Token, sandbox.teeSigner)
    // Reading the token's events runs its sync, which needs its immutables stored in this PXE.
    await tokens.getTokenContract()
    const device = deviceOn()
    const { created, owed } = await rebuildWithdrawals({
      source: createWithdrawEventSource({
        wallet,
        portal: sandbox.portalDomain,
        accountAddress: restored.getAddress().toString(),
        readExecutor: (address) => readWithdrawalExecutor(l1, address, "plain"),
      }),
      attestedIds: async (l2TxHash) =>
        (
          await fetchWithdrawalIds(wallet.node, TxHash.fromString(l2TxHash), l2Token)
        ).map(({ withdrawalId }) => withdrawalId.toString()),
      store: device.store,
      ownToken: true,
      tokenSymbol: symbol,
      tokenDecimals: sandbox.tokenDecimals,
      networkId: wallet.networkId,
      deployment: { portal: tuple.portal as Hex, l2Token: tuple.l2Token },
      now,
    })
    expect(created).toHaveLength(1)
    expect(owed).toEqual([])
    return device
  }

  it("is one record from its send to its last release, and on a new device", async () => {
    const backend = memoryBackend()
    const sender = deviceOn(backend)
    await withdraw(sender)

    // The send bound every message to its own withdrawal in the burn, whose amounts are all equal.
    const sent = await sender.only()
    const burnHash = TxHash.fromString(sent.l2TxHash!)
    expect(sent.phase).toBe("l2_mined")
    expect(sent.blockNumber).toBe((await sandbox.node.getTxReceipt(burnHash)).blockNumber)
    const attested = await fetchWithdrawalIds(sandbox.node, burnHash, l2Token)
    expect(new Set(idsOf(sent)).size).toBe(COUNT)
    expect(Object.fromEntries(withdrawalMessages(sent).map((m) => [m.withdrawalId, m]))).toEqual(
      Object.fromEntries(
        attested.map(({ withdrawalId, messageHash }) => [
          withdrawalId.toString(),
          expect.objectContaining({
            amount: cap.toString(),
            messageHash: messageHash.toString(),
            released: false,
          }),
        ]),
      ),
    )

    const waiting = await sender.tracked()
    expect(waiting.phase).toBe("finalizing_l1")
    expect(releasedIdsOf(waiting)).toEqual([])

    // L1 releases two of them, which are not next to each other.
    const [first, , third] = withdrawalMessages(waiting)
    const early: Released[] = []
    for (const { finalizationRequest } of [first!, third!])
      early.push(await release(waiting, { finalizationRequest: finalizationRequest! }))
    expect(early.map(({ withdrawalId }) => withdrawalId)).toEqual([
      first!.withdrawalId,
      third!.withdrawalId,
    ])
    expect(early[1]!.payout - early[0]!.payout).toBe(PROVER_TIP)

    const partly = await sender.tracked()
    expect(releasedIdsOf(partly)).toEqual(early.map(({ withdrawalId }) => withdrawalId))
    expect(partly.phase).toBe("finalizing_l1")
    expect(partly.phaseEnteredAt).toBe(waiting.phaseEnteredAt)
    expect(receivedFigure(partly)).toBeUndefined()
    const { spent } = await readReleases(
      rails,
      partly,
      withdrawalMessages(partly).filter(({ released }) => released),
    )
    expect(spent).toEqual(
      early.map((tx) => ({ withdrawalId: tx.withdrawalId, outcome: paidBy(tx) })),
    )

    // The page reloads, and the user releases one of the two that are left.
    const reloaded = deviceOn(backend)
    const kept = await reloaded.only()
    expect(kept).toEqual(partly)
    expect(
      canSelfFinalizeWithdrawal(kept, waiting.phaseEnteredAt! + WITHDRAWAL_DELAYED_THRESHOLD_MS),
    ).toBe(true)
    const ids = idsOf(kept).flatMap((id) => id ?? [])
    const reads = await rails.finalizationReader.spentMany(ids)
    const unspent = ids.filter((_, i) => {
      const read = reads[i]!
      return read.status === "success" && !read.result
    })
    expect(unspent).toHaveLength(COUNT - early.length)
    const target = releaseTarget(kept, unspent)!
    const { withdrawalId } = target
    expect(unspent).toContain(withdrawalId)
    const keep = (manual: ManualRelease) =>
      reloaded.store.apply(kept.localId, {
        type: "manualRelease",
        withdrawalId,
        release: manual,
        ...burnSeen(target),
      })
    const own = await release(
      kept,
      { finalizationRequest: target.finalizationRequest! },
      async (hash) => {
        await keep({ hash, state: "pending" })
      },
    )
    expect(own.withdrawalId).toBe(withdrawalId)
    const manual = { hash: own.hash, state: "succeeded" } as const
    await keep(manual)
    // Only what L1 has spent counts as released.
    expect(releasedIdsOf(await reloaded.only())).toEqual(early.map((tx) => tx.withdrawalId))

    const almost = await reloaded.tracked()
    expect(withdrawalMessages(almost).map((m) => m.manualRelease)).toEqual(
      ids.map((id) => (id === withdrawalId ? manual : undefined)),
    )
    expect(new Set(releasedIdsOf(almost))).toEqual(
      new Set([...early, own].map((tx) => tx.withdrawalId)),
    )
    expect(almost.phase).toBe("finalizing_l1")
    expect(receivedFigure(almost)).toBeUndefined()

    // The last release ends it.
    const [left, ...others] = withdrawalMessages(almost).filter(({ released }) => !released)
    expect(others).toEqual([])
    const last = await release(almost, {
      owner: account.getAddress(),
      withdrawalId: left!.withdrawalId!,
    })
    const ended = await reloaded.tracked()
    expect(ended.phase).toBe("done")
    const releases = [...early, own, last]
    expect(withdrawalMessages(ended).map(({ outcome }) => outcome)).toEqual(
      ids.map((id) => paidBy(releases.find((tx) => tx.withdrawalId === id)!)),
    )
    const landed = await received()
    expect(receivedFigure(ended)?.atomic).toBe(landed)
    // The fees and tips the record was made with are what L1 took.
    expect(withdrawalAmounts(ended).netAtomic).toBe(landed)

    const fresh = await additionalWallet(sandbox, `pxe-fresh-${Date.now()}`)
    try {
      const restored = await rebuiltOn(fresh)
      expect(idsOf(await restored.only())).toEqual(ids)
      expect(factsOf(await restored.tracked())).toEqual(factsOf(ended))
    } finally {
      await fresh.stop()
    }
  })
})
