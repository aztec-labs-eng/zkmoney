// What the sdk says of a burn, at send and on a scan: each withdrawal by name, whether they are all
// there, and whether a burn it could not read is worth another scan. Oxide's own recovery runs over
// a fake PXE and node.
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { NO_WAIT } from "@aztec-labs/aztec.js/contracts"
import { TxSimulationResultWithAppOffset } from "@aztec-labs/aztec.js/wallet"
import { PRIVATE_LOG_SIZE_IN_FIELDS } from "@aztec-labs/constants"
import { Buffer32 } from "@aztec-labs/foundation/buffer"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Gas, GasFees } from "@aztec-labs/stdlib/gas"
import { PrivateLog } from "@aztec-labs/stdlib/logs"
import { BlockHeader, ExecutionPayload, TxEffect, TxHash } from "@aztec-labs/stdlib/tx"
import { BaseWallet } from "@aztec-labs/wallet-sdk/base-wallet"
import { encodePlainWithdrawalPayload } from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import { computeSiloedWithdrawalMessageHashesTag } from "@oxide/oxide-lib/da_extractors.js"
import { computeWithdrawMessageHash, computeWithdrawalId } from "@oxide/oxide-lib/hash.js"
import {
  ACCOUNTING_EFFECT_IDENTIFIER,
  WITHDRAWAL_EFFECT_TYPE,
} from "@oxide/oxide-lib/oxide_constants.gen.js"
import { ZERO_K1_NOTE_SIGNATURE, type TokenOperation } from "@oxide/oxide-lib/types.js"
import {
  decodeFinalizationData,
  toOutboxWithdrawal,
  type WithdrawalFinalizationData,
} from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import {
  RECOVERY_CHUNK_BYTES,
  chunkRecoveryData,
} from "@oxide/oxide-lib/withdrawal_recovery_data.js"
import { getAddress, type Hex } from "viem"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ObsidionWallet, type TxHashCallback } from "../../../src/obsidion/ObsidionWallet.js"
import { recoverSkyEscrowBurns } from "../../../src/oxide/escrow/skyEscrowBurns.js"
import { recoverVaultMoveBurns } from "../../../src/oxide/holdings/moveBurns.js"
import { isWholeBurn } from "../../../src/oxide/withdrawal/withdrawalIdentity.js"
import { buildSponsoredTeeOperation } from "../../../src/services/tee/sponsoredTeeOperation.js"
import { buildTeeOperation } from "../../../src/services/tee/teeOperation.js"
import { createWithdrawEventSource } from "../../../src/services/withdrawal/withdrawEventSource.js"

const TX = TxHash.fromField(new Fr(7n))
const BURN = TX.toString()
const PORTAL = {
  l1Portal: EthAddress.fromNumber(0xb0),
  l1ChainId: 31337n,
  l2Token: AztecAddress.fromNumberUnsafe(3),
  teeRegistry: EthAddress.fromNumber(0xb1),
  rollupVersion: 7n,
}

/** Withdrawals of `amounts`, each with the randomness that sets it apart from an equal one. */
const withdrawalsOf = (amounts: bigint[]): WithdrawalFinalizationData[] =>
  amounts.map((amount, i) => ({
    executor: EthAddress.fromNumber(0xe0),
    amount,
    proverTip: 0n,
    randomness: new Fr(i + 1),
    withdrawalSignature: ZERO_K1_NOTE_SIGNATURE,
    userPayload: encodePlainWithdrawalPayload({
      recipient: EthAddress.fromNumber(0xa1),
      relayerTip: 2n,
    }),
  }))

const messageHashOf = (withdrawal: WithdrawalFinalizationData) =>
  computeWithdrawMessageHash(PORTAL, toOutboxWithdrawal(withdrawal))
const requestOf = (request: Hex) => decodeFinalizationData(Buffer.from(request.slice(2), "hex"))

/** The indexed effect of a tx that attests and sends `withdrawals`. */
async function effectOf(withdrawals: WithdrawalFinalizationData[]) {
  const hashes = withdrawals.map(messageHashOf)
  const fields = Array.from({ length: PRIVATE_LOG_SIZE_IN_FIELDS }, () => Fr.ZERO)
  fields[0] = await computeSiloedWithdrawalMessageHashesTag(PORTAL.l2Token)
  hashes.forEach((hash, i) => (fields[i + 1] = hash))
  const data = TxEffect.empty()
  data.privateLogs = [new PrivateLog(fields as PrivateLog["fields"], hashes.length + 1)]
  data.l2ToL1Msgs = hashes
  return { data }
}

/** The recovery events of `withdrawals`, in the order the token emits them. */
const eventsOf = (withdrawals: WithdrawalFinalizationData[], memo = Buffer.alloc(0), txHash = TX) =>
  withdrawals
    .flatMap((finalizationData) => chunkRecoveryData({ finalizationData, memo }))
    .map((chunk) => ({
      event: { fields: chunk.map((f) => f.toBigInt()) },
      metadata: { txHash },
    }))

type Chain = {
  events: ReturnType<typeof eventsOf>
  effect: (txHash: TxHash) => Promise<unknown>
  receipt?: (txHash: TxHash) => Promise<unknown>
}

/** A wallet whose PXE holds `chain.events`, over a node that answers `chain.effect` and `chain.receipt`. */
const walletOn = (chain: Chain) =>
  ({
    getPrivateEvents: async () => chain.events,
    node: {
      getTxEffect: chain.effect,
      getTxReceipt: chain.receipt ?? (async () => ({ blockNumber: 3 })),
    },
  } as unknown as ObsidionWallet)

const OWNER = AztecAddress.fromNumberUnsafe(2)
const RANGE = { fromBlock: 1, toBlockExclusive: 4 }

const sourceOn = (chain: Chain, onSighted?: (txHash: string) => void) =>
  createWithdrawEventSource({
    wallet: walletOn(chain),
    portal: PORTAL,
    accountAddress: OWNER.toString(),
    onSighted,
    readExecutor: async (address) => ({
      address,
      kind: "plain",
      portal: getAddress(PORTAL.l1Portal.toString()),
      fee: 1n,
    }),
  })

const scan = (chain: Chain) =>
  sourceOn(chain).scanWithdrawals(RANGE.fromBlock, RANGE.toBlockExclusive)

describe("a scanned burn", () => {
  it.each([
    { holds: "one withdrawal", amounts: [5n] },
    { holds: "several of one amount", amounts: [5n, 5n, 5n] },
  ])("that holds $holds is whole, each named as the portal and the relayer know it", async (c) => {
    const sent = withdrawalsOf(c.amounts)
    const effect = await effectOf(sent)
    const scanned = await scan({ events: eventsOf(sent), effect: async () => effect })

    expect(scanned).toMatchObject({ unread: [], unreadable: [] })
    expect(scanned.withdrawals).toHaveLength(sent.length)
    for (const withdrawal of sent) {
      const messageHash = messageHashOf(withdrawal)
      const id = computeWithdrawalId(TX, messageHash).toString()
      const named = scanned.withdrawals.filter((w) => w.withdrawalId === id)
      const { amount } = withdrawal
      expect(named).toMatchObject([{ txHash: BURN, amount, messageHash: messageHash.toString() }])
      expect(requestOf(named[0]!.finalizationRequest)).toEqual(withdrawal)
    }
    expect(isWholeBurn(scanned.withdrawals, scanned.attested.get(BURN)!)).toBe(true)
  })

  it("is whole only once every withdrawal it attests is found, in any order", async () => {
    const sent = withdrawalsOf([5n, 5n])
    const effect = await effectOf(sent)
    const found = async (events: typeof sent) => {
      const scanned = await scan({ events: eventsOf(events), effect: async () => effect })
      const { withdrawals, attested } = scanned
      return { count: withdrawals.length, whole: isWholeBurn(withdrawals, attested.get(BURN)!) }
    }

    expect(await found(sent.slice(1))).toEqual({ count: 1, whole: false })
    expect(await found([...sent].reverse())).toEqual({ count: sent.length, whole: true })
  })
})

describe("a burn the scan could not read", () => {
  const sent = withdrawalsOf([5n])

  it("stays unread when its effect fails to read once and then reads", async () => {
    const effect = await effectOf(sent)
    let reads = 0
    const chain = {
      events: eventsOf(sent),
      effect: async () => {
        if (reads++ === 0) throw new Error("node unreachable")
        return effect
      },
    }

    expect(await scan(chain)).toMatchObject({ withdrawals: [], unread: [BURN], unreadable: [] })
    expect(await scan(chain)).toMatchObject({ withdrawals: [{ txHash: BURN }], unread: [] })
  })

  it("stays unread while a continuation of its recovery data is missing", async () => {
    const effect = await effectOf(sent)
    // A memo of a whole chunk takes the record into a second one.
    const events = eventsOf(sent, Buffer.alloc(RECOVERY_CHUNK_BYTES))
    const chain = { events: events.slice(0, -1), effect: async () => effect }

    expect(await scan(chain)).toMatchObject({ withdrawals: [], unread: [BURN], unreadable: [] })
    chain.events = events
    expect(await scan(chain)).toMatchObject({ withdrawals: [{ txHash: BURN }], unread: [] })
  })

  it("stays unread alone when its receipt read fails, and fails a list and a move replay", async () => {
    const other = TxHash.fromField(new Fr(8n))
    const nodeDown = new Error("node unreachable")
    const effect = await effectOf(sent)
    const source = (onSighted?: (txHash: string) => void) =>
      sourceOn(
        {
          events: [...eventsOf(sent), ...eventsOf(sent, undefined, other)],
          effect: async () => effect,
          receipt: async (txHash) => {
            if (txHash.equals(TX)) throw nodeDown
            return { blockNumber: 3 }
          },
        },
        onSighted,
      )
    const { fromBlock, toBlockExclusive } = RANGE
    const { withdrawals, unread, nodeError } = await source().scanWithdrawals(
      fromBlock,
      toBlockExclusive,
    )

    expect(withdrawals.map((w) => w.txHash)).toEqual([other.toString()])
    expect(unread).toEqual([BURN])
    expect(nodeError).toBe(nodeDown)

    const sighted: string[] = []
    const listed = source((txHash) => void sighted.push(txHash))
    await expect(listed.listWithdrawals(fromBlock, toBlockExclusive)).rejects.toBe(nodeDown)
    expect(sighted).toEqual([])
    const replay = recoverSkyEscrowBurns(source(), { factories: [], ...RANGE })
    await expect(replay).rejects.toBe(nodeDown)
  })

  it.each([
    { attests: "no withdrawal", attested: [], unread: [], unreadable: [BURN] },
    { attests: "another one", attested: withdrawalsOf([6n]), unread: [BURN], unreadable: [] },
  ])("is given up only when its effect attests no withdrawal: it attests $attests", async (c) => {
    const effect = await effectOf(c.attested)
    const { withdrawals, unread, unreadable } = await scan({
      events: eventsOf(sent),
      effect: async () => effect,
    })
    expect(withdrawals).toEqual([])
    expect({ unread, unreadable }).toEqual({ unread: c.unread, unreadable: c.unreadable })
  })
})

describe("a move replay", () => {
  it.each([
    { node: "has not indexed", indexed: false },
    { node: "has indexed", indexed: true },
  ])("waits for a failed burn only until it is indexed: the node $node it", async (c) => {
    const sent = withdrawalsOf([5n])
    const effect = await effectOf(sent)
    const chain = {
      events: eventsOf(sent, Buffer.alloc(RECOVERY_CHUNK_BYTES)).slice(0, -1),
      effect: async () => (c.indexed ? effect : undefined),
    }
    const sighted: string[] = []
    const source = sourceOn(chain, (txHash) => void sighted.push(txHash))
    const vault = { wallet: walletOn(chain), portal: PORTAL, owner: OWNER, executors: [] }
    const waitsFor = c.indexed ? [] : [BURN]

    expect((await recoverVaultMoveBurns({ ...vault, ...RANGE })).unread).toEqual(waitsFor)
    expect((await recoverSkyEscrowBurns(source, { factories: [], ...RANGE })).unread).toBe(
      waitsFor.length > 0,
    )
    // What binds a vault's rail, and so starts its replay again.
    expect(sighted).toEqual(waitsFor)
    // The withdrawal scan reports it either way.
    expect((await scan(chain)).unread).toEqual([BURN])
  })

  it("fails on either rail when the node does not answer for a burn, which the scan reports", async () => {
    const nodeDown = new Error("node unreachable")
    const chain = {
      events: eventsOf(withdrawalsOf([5n])),
      effect: async () => {
        throw nodeDown
      },
    }
    const sighted: string[] = []
    const source = sourceOn(chain, (txHash) => void sighted.push(txHash))
    const vault = { wallet: walletOn(chain), portal: PORTAL, owner: OWNER, executors: [] }

    await expect(recoverVaultMoveBurns({ ...vault, ...RANGE })).rejects.toBe(nodeDown)
    await expect(recoverSkyEscrowBurns(source, { factories: [], ...RANGE })).rejects.toBe(nodeDown)
    expect(await scan(chain)).toMatchObject({ withdrawals: [], unread: [BURN], unreadable: [] })

    // A list has nowhere to report the burn, so the rescan that reads one runs again.
    sighted.length = 0
    await expect(source.listWithdrawals(RANGE.fromBlock, RANGE.toBlockExclusive)).rejects.toBe(
      nodeDown,
    )
    expect(sighted).toEqual([])
  })
})

const call = (name: string) => {
  const made = { request: async () => new ExecutionPayload([{ name } as never], [], [], []) }
  return { ...made, with: () => made }
}

/** A batch that makes `withdrawals`, signed by an enclave that attests whatever it is given. */
const batchOf = (withdrawals: WithdrawalFinalizationData[]) => ({
  tokenContract: { address: PORTAL.l2Token, methods: { publish_da: () => call("publish_da") } },
  signer: {
    teeRegistry: PORTAL.teeRegistry,
    signTokenOperation: async (operation: TokenOperation) => ({
      signatures: [],
      withdrawalSignatures: operation.withdrawals.map(() => ZERO_K1_NOTE_SIGNATURE),
      requiredNullifiers: [],
      teeNotes: [],
      withdrawalMessageHashes: operation.withdrawals.map((w) =>
        computeWithdrawMessageHash(PORTAL, w),
      ),
      publicKey: { x: Buffer32.random(), y: Buffer32.random() },
      registrationLeafIndex: 0n,
    }),
  },
  operations: withdrawals.map((w) => ({
    ...w,
    kind: "withdraw",
    buildFinalizationRequestCall: () => call("request"),
  })),
  operationClassWitnesses: [],
  buildOperationCall: () => call("withdraw"),
  plainWithdrawal: { executor: withdrawals[0]!.executor, fee: 0n },
})

const paths = {
  "sponsored": (wallet: ObsidionWallet, batch: ReturnType<typeof batchOf>) =>
    buildSponsoredTeeOperation(
      { wallet, node: wallet.node },
      batch as never,
      {
        buildClaimSponsorPayload: async () => new ExecutionPayload([], [], [], []),
        claimFpcSponsoredFee: () => ({}),
      } as never,
    ),
  "account's own": (wallet: ObsidionWallet, batch: ReturnType<typeof batchOf>) =>
    buildTeeOperation({ wallet, node: wallet.node } as never, {} as never, batch as never),
}

/** What `BaseWallet` keeps protected of a send: its simulation and its request. */
type SendSteps = {
  simulateViaEntrypoint: BaseWallet["simulateViaEntrypoint"]
  createTxExecutionRequestFromPayloadAndFee: BaseWallet["createTxExecutionRequestFromPayloadAndFee"]
}

/** A wallet whose simulation emits the effects of `withdrawals`, and whose proven tx is `TX`. */
function burningWallet(withdrawals: WithdrawalFinalizationData[]) {
  const publicInputs = {
    gasUsed: Gas.empty(),
    constants: { anchorBlockHeader: BlockHeader.empty() },
    getNonEmptyNullifiers: () => [],
    getNonEmptyNoteHashes: () => [],
  }
  const entrypoint = {
    publicInputs: { callContext: { contractAddress: PORTAL.l2Token } },
    offchainEffects: withdrawals.map(toOutboxWithdrawal).map((w) => ({
      data: [
        new Fr(ACCOUNTING_EFFECT_IDENTIFIER),
        new Fr(WITHDRAWAL_EFFECT_TYPE),
        w.executor.toField(),
        w.userPayloadHash,
        new Fr(w.amount),
        new Fr(w.proverTip),
        w.randomness,
      ],
    })),
    nestedExecutionResults: [],
  }
  const simulated = { privateExecutionResult: { entrypoint }, publicInputs } as never
  const steps = BaseWallet.prototype as unknown as SendSteps
  vi.spyOn(steps, "simulateViaEntrypoint").mockResolvedValue(
    TxSimulationResultWithAppOffset.fromResultAndOffset(simulated, 0),
  )
  vi.spyOn(steps, "createTxExecutionRequestFromPayloadAndFee").mockResolvedValue({} as never)
  const pxe = {
    sync: async () => {},
    getSyncedBlockHeader: async () => BlockHeader.empty(),
    proveTx: async () => ({
      publicInputs,
      getOffchainEffects: () => [],
      toTx: async () => ({ getTxHash: () => TX }),
    }),
  }
  const txsLimits = { gas: { daGas: 1e9, l2Gas: 1e9 } }
  const node = {
    getNodeInfo: async () => ({ l1ChainId: 1, rollupVersion: 1, txsLimits }),
    getTxEffect: async () => undefined,
    sendTx: async () => {},
  }
  return new ObsidionWallet(pxe as never, node as never, "0xrollup")
}

describe("a sent burn", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    { path: "sponsored" as const, holds: "one withdrawal", amounts: [5n] },
    { path: "sponsored" as const, holds: "two of one amount", amounts: [5n, 5n] },
    { path: "account's own" as const, holds: "one withdrawal", amounts: [5n] },
  ])("on the $path path that holds $holds is reported as a scan reads it", async (c) => {
    const withdrawals = withdrawalsOf(c.amounts)
    const wallet = burningWallet(withdrawals)
    let sent: Parameters<TxHashCallback>[1] | undefined
    await wallet.sendTx(new ExecutionPayload([{} as never], [], [], []), {
      from: NO_FROM,
      wait: NO_WAIT,
      fee: { gasSettings: { maxFeesPerGas: new GasFees(1, 1) } },
      finalize: (await paths[c.path](wallet, batchOf(withdrawals))).sendOpts.finalize,
      onTxHash: async (_hash, tx) => void (sent = tx),
    })

    const reported = sent!.withdrawals!
    expect(reported.map((w) => w.amount)).toEqual(c.amounts)
    expect(sent!.finalizationRequests).toEqual(reported.map((w) => w.finalizationRequest))
    // The burn as the chain then holds it, from the requests the send reported.
    const burned = reported.map((w) => requestOf(w.finalizationRequest))
    const effect = await effectOf(burned)
    const scanned = await scan({ events: eventsOf(burned), effect: async () => effect })
    expect(scanned.withdrawals).toMatchObject(reported)
    expect(isWholeBurn(reported, scanned.attested.get(BURN)!)).toBe(true)
  })
})
