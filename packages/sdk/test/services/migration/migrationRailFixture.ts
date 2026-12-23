/**
 * A rail of the ClaimFPC over fakes of the wallet, the node and L1. A test sends an upgrade's
 * transactions through the real rail and the real relay client, and reads back what each one asked.
 */
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import { TxExecutionResult, TxStatus, type TxHash } from "@aztec-labs/stdlib/tx"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import type { Address } from "viem"
import { vi } from "vitest"
import {
  buildClaimFpcPolicy,
  claimFpcBatchTerms,
} from "../../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"
import {
  byAnyEntry,
  relayEntry,
  relayForwarderEntries,
} from "../../../src/feePaymentMethod/claimFpc/policyEntries.js"
import { priceRelay, type RelayQuoteInputs } from "../../../src/relay/relayQuote.js"
import { relayDeadline } from "../../../src/relay/relayRequest.js"
import {
  planSponsoredRelays,
  readRelayQuote,
  type PlannedRelay,
} from "../../../src/relay/sponsoredRelays.js"
import type {
  MigrationGateWitness,
  UpgradeRailContext,
} from "../../../src/services/migration/metadataMigration.js"

export type Receipt = { status: TxStatus; executionResult?: TxExecutionResult }
export const DROPPED: Receipt = { status: TxStatus.DROPPED }
export const PENDING: Receipt = { status: TxStatus.PENDING }
export const PROPOSED: Receipt = {
  status: TxStatus.PROPOSED,
  executionResult: TxExecutionResult.SUCCESS,
}
export const CHECKPOINTED: Receipt = {
  status: TxStatus.CHECKPOINTED,
  executionResult: TxExecutionResult.SUCCESS,
}
export const REVERTED: Receipt = {
  status: TxStatus.CHECKPOINTED,
  executionResult: TxExecutionResult.REVERTED,
}

/** The timestamp of the fake chains' latest blocks at first, which dates every request. */
export const CHAIN_NOW = 1_800_000_000n
/** `CHAIN_NOW` on the device's clock: a test that reads a deadline starts its fake clock here. */
export const NOW_MS = Number(CHAIN_NOW) * 1000
/** The deadline of a request sent at `CHAIN_NOW`, as a record tracks it. */
export const DEADLINE = Number(relayDeadline(CHAIN_NOW))
export const USER = AztecAddress.fromNumberUnsafe(2)

const FPC = AztecAddress.fromNumberUnsafe(0xf9c)
const LEDGER = AztecAddress.fromNumberUnsafe(0x1ed9e7)
const ROLLUP = `0x${"aa".repeat(20)}`

const INPUTS: RelayQuoteInputs = {
  baseFee: 2_000_000_000n,
  priorityFee: 100_000_000n,
  claimBaseFee: 1_000_000_000n,
  ethPerFeeAsset: 5_000_000n,
}

/** A transaction the fake wallet took: the FPC call it enters through, and what that call asks. */
export interface SentBatch {
  hash: string
  /** `subscribe` opens the rail's allowance; `sponsor` spends the note an earlier batch left. */
  entrypoint: string
  railId: number
  user: AztecAddress
  /** The max cost of the batch's relay requests. */
  charge: bigint
}

export const txHash = (n: number) => `0x${n.toString(16).padStart(64, "0")}`

/** The witness of a v5 account's migration gate; the fake node never checks it. */
export const GATE: MigrationGateWitness = {
  kind: "migration",
  bootstrapPubKeyX: new Uint8Array(32).fill(1),
  bootstrapPubKeyY: new Uint8Array(32).fill(2),
  keyWitness: new Uint8Array(32).fill(3),
  nameHash: new Uint8Array(32).fill(4),
  nonce: new Uint8Array(32).fill(5),
  deadline: new Uint8Array(32).fill(6),
  claimSig: new Uint8Array(64).fill(7),
}

/** An L1 function a rail relays, up to a gas cap. */
export interface RelayedFunction {
  to: Address
  selector: number
  cap: bigint
}

/**
 * Rail `railId`, whose policy relays only `relayed`: a request for any other L1 function is refused
 * before anything is sent. Each send takes the next hash, starting at `firstHash`, and leaves the
 * account an allowance note on its rail. A hash has no receipt until the test gives it one.
 */
export async function migrationRailFixture(
  relayed: RelayedFunction[],
  { railId = 3, firstHash = 1 }: { railId?: number; firstHash?: number } = {},
) {
  const fpcArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)
  const price = priceRelay(INPUTS, { waitsForProof: false, withLatencyTip: false })
  /** Rail `id` of the same FPC, which relays only `functions`. */
  const railOf = async (id: number, functions: RelayedFunction[]): Promise<UpgradeRailContext> => ({
    fpcAddress: FPC,
    fpcArtifact,
    railId: id,
    gate: "migration",
    policy: await buildClaimFpcPolicy(
      [
        byAnyEntry(),
        ...(await relayForwarderEntries(fpcArtifact)),
        ...functions.map(({ to, selector, cap }) => relayEntry(to, selector, cap)),
      ],
      LEDGER,
    ),
    allowance: 10n ** 24n,
    refillPeriod: 604_800n,
    maxAztecPerGas: price.maxAztecPerGas * 4n,
    maxPriorityAztecPerGas: price.maxPriorityAztecPerGas * 4n,
    maxRelayTip: price.relayTip * 4n,
    maxLatencyTip: 0n,
    user: USER,
  })
  const rail = await railOf(railId, relayed)
  const chain = {
    /** The rails on which the account holds an allowance note. */
    held: new Set<number>(),
    /** The account's bootstrap key already subscribed on a rail. */
    keySubscribed: false,
    /** An eth_call of any L1 call reverts. */
    l1Reverts: false,
    /** The base fee of the pending L1 block. A rail pays up to four times the fixture's. */
    baseFee: INPUTS.baseFee,
    /** The timestamp of the latest block, on L2 and on L1. */
    now: CHAIN_NOW,
    receipts: new Map<string, Receipt>(),
    sent: [] as SentBatch[],
    /** Thrown by the next send, after its hash is saved when `afterHash`. */
    sendError: undefined as { error: unknown; afterHash?: boolean } | undefined,
  }
  let next = firstHash
  const wallet = {
    node: {
      getL1ContractAddresses: async () => ({ rollupAddress: EthAddress.fromString(ROLLUP) }),
      getBlockData: async () => ({ header: { globalVariables: { timestamp: chain.now } } }),
      getTxReceipt: async (hash: TxHash) => chain.receipts.get(hash.toString()) ?? PENDING,
      findLeavesIndexes: async () => [chain.keySubscribed ? 1n : undefined],
    },
    pxe: {
      getContractInstance: async () => ({ originalContractClassId: 1 }),
      getContractArtifact: async () => fpcArtifact,
    },
    // `has_allowance(user, rail_id)`.
    executeUtility: async ({ args }: { args: Fr[] }) => ({
      result: [new Fr(chain.held.has(Number(args[1]!.toBigInt())) ? 1n : 0n)],
      offchainEffects: [],
    }),
    sendTx: async (
      payload: { calls: FunctionCall[] },
      opts: { onTxHash(hash: string): Promise<void> },
    ) => {
      const failure = chain.sendError
      chain.sendError = undefined
      if (failure && !failure.afterHash) throw failure.error
      const [entrypoint] = payload.calls
      const terms = claimFpcBatchTerms(entrypoint!)
      const hash = txHash(next++)
      await opts.onTxHash(hash)
      chain.sent.push({ hash, entrypoint: entrypoint!.name, ...terms })
      chain.held.add(terms.railId)
      if (failure) throw failure.error
    },
  }
  const client = {
    getBlock: async () => ({ baseFeePerGas: chain.baseFee, timestamp: chain.now }),
    getBlockNumber: async () => 1n,
    getFeeHistory: async () => ({ baseFeePerGas: [INPUTS.claimBaseFee, INPUTS.baseFee] }),
    estimateMaxPriorityFeePerGas: async () => INPUTS.priorityFee,
    // The rollup's fee asset price, and any portal's per-transaction cap.
    readContract: async ({ functionName }: { functionName: string }): Promise<unknown> =>
      functionName === "getEthPerFeeAsset" ? INPUTS.ethPerFeeAsset : 10n ** 30n,
    call: async () => {
      if (chain.l1Reverts) throw new Error("execution reverted")
      return {}
    },
  }
  /** What the relay client charges a batch on `on` for one request of `relay`, at L1's fees now. */
  const charge = async (relay: PlannedRelay, on = rail) => {
    const quote = await readRelayQuote(wallet.node as never, client as never)
    return (await planSponsoredRelays(on, quote, [relay])).charge
  }
  /** Moves the device's clock and both chains' to `ms`. */
  const at = (ms: number) => {
    vi.setSystemTime(ms)
    chain.now = BigInt(Math.floor(ms / 1000))
  }
  return { rail, railOf, wallet, client, chain, charge, at }
}
