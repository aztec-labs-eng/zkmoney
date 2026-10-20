/**
 * Follows an unstake after its transaction: finds each escrow's deposits back into the portal, claims them into the
 * private balance, and reads where each queued part stands. A rescan rebuilds the records from chain: every escrow's
 * args are public, and only this wallet can derive the commitments they name.
 */
import type { AztecAddress } from "@aztec/aztec.js/addresses"
import type { TokenService } from "@obsidion/sdk"
import { exitQueueAbi, readPendingRequests, readUserOpNonce } from "@obsidion/sdk"
import {
  StakeEscrowFactoryAbi,
  StakeEscrowRoute,
  predictStakeEscrowAddressLocally,
  type StakeEscrowArgs,
} from "@oxide/experiments/stake/stake_escrow.js"
import { OperationExecutorAbi, OxideAccountAbi, OxidePortalAbi } from "@oxide/l1-contracts"
import { LegacyOperationExecutorAbi } from "@oxide/l1-contracts/legacy_operation_executor.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import {
  decodeAbiParameters,
  decodeFunctionData,
  erc20Abi,
  getAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { isAlreadyClaimedError } from "../../../oxide/depositClaimErrors"
import { deriveUnstakeSalts, type FieldLike } from "../../../oxide/oxideAccountKeys"
import { loadArgs } from "./unstake"
import type {
  StoredEscrowArgs,
  UnstakeLeg,
  UnstakeRecord,
  UnstakeTrancheState,
} from "./unstakeTypes"

const SCAN_WINDOW = 10_000n
const SCAN_WINDOWS_PER_SYNC = 20

export interface UnstakeSettleDeps {
  client: Pick<
    PublicClient,
    "getContractEvents" | "getBlockNumber" | "getBlock" | "readContract" | "getTransaction"
  >
  portal: Address
  masterSecret: FieldLike
  recipient: AztecAddress
  claimer: () => Promise<Pick<TokenService, "claimSweptDeposit">>
}

/** The escrow ran inside `runWithUserOp`. */
async function legRan(
  deps: UnstakeSettleDeps,
  factory: Address,
  escrow: Address,
  fromBlock: bigint,
) {
  const logs = await deps.client.getContractEvents({
    address: factory,
    abi: StakeEscrowFactoryAbi,
    eventName: "LegRun",
    args: { escrow },
    fromBlock,
  })
  return logs.length > 0
}

/** Every deposit of the leg's escrow: its chunks share one transaction, so they come from one block. */
async function findDeposits(
  leg: UnstakeLeg,
  deps: UnstakeSettleDeps,
): Promise<{ deposits: UnstakeLeg["deposits"]; scanFrom: string }> {
  const head = await deps.client.getBlockNumber()
  let from = BigInt(leg.scanFrom)
  for (let window = 0; window < SCAN_WINDOWS_PER_SYNC && from <= head; window++) {
    const to = from + SCAN_WINDOW - 1n < head ? from + SCAN_WINDOW - 1n : head
    const logs = await deps.client.getContractEvents({
      address: deps.portal,
      abi: OxidePortalAbi,
      eventName: "Deposit",
      args: { recipientCommitment: leg.args.recipientCommitment },
      fromBlock: from,
      toBlock: to,
    })
    if (logs.length > 0) {
      const block = logs[0]!.blockNumber
      return {
        deposits: logs
          .filter((log) => log.blockNumber === block)
          .map((log) => ({
            inboxIndex: log.args.index!.toString(),
            amount: log.args.amount!.toString(),
            claimed: false,
            ...(log.transactionHash ? { txHash: log.transactionHash } : {}),
            ...(log.blockNumber ? { blockNumber: log.blockNumber.toString() } : {}),
          })),
        scanFrom: from.toString(),
      }
    }
    from = to + 1n
  }
  return { deposits: [], scanFrom: from.toString() }
}

/**
 * One pass over a record: find and claim deposits, and settle the transaction that ran now. Claims that fail, usually
 * because the deposit's message has not reached L2 yet, wait for the next pass and come back as `claimError`.
 */
export async function settleUnstake(
  record: UnstakeRecord,
  deps: UnstakeSettleDeps,
): Promise<{ record: UnstakeRecord; stored: boolean; claimError?: unknown }> {
  let stored = false
  let claimError: unknown
  const legs: UnstakeLeg[] = []
  for (const leg of record.legs) {
    if (leg.settled) {
      legs.push(leg)
      continue
    }
    let next = leg
    if (next.deposits.length === 0) {
      const found = await findDeposits(next, deps)
      next = { ...next, ...found }
    }
    if (next.kind === "paid" && next.deposits.length === 0) {
      next = (await legRan(deps, record.factory, next.escrow, BigInt(leg.scanFrom)))
        ? { ...next, settled: true }
        : next
      legs.push(next)
      continue
    }
    const salt = deriveUnstakeSalts(deps.masterSecret, next.args.nonce).recipient
    const deposits = []
    for (const deposit of next.deposits) {
      if (deposit.claimed) {
        deposits.push(deposit)
        continue
      }
      try {
        const claimer = await deps.claimer()
        await claimer.claimSweptDeposit({
          inboxIndex: BigInt(deposit.inboxIndex),
          amount: BigInt(deposit.amount),
          recipient: deps.recipient,
          sharedSecretSalt: salt,
        })
        stored = true
        deposits.push({ ...deposit, claimed: true })
      } catch (err) {
        if (isAlreadyClaimedError(err)) deposits.push({ ...deposit, claimed: true })
        else {
          claimError ??= err
          deposits.push(deposit)
        }
      }
    }
    legs.push({
      ...next,
      deposits,
      settled: deposits.length > 0 && deposits.every((d) => d.claimed),
    })
  }

  let phase = record.phase
  let failure = record.failure
  const runner = legs[0]
  if (phase === "sent" && runner) {
    if (runner.deposits.length > 0 || runner.settled) phase = "done"
    else if (await nonceSpentElsewhere(record, deps, runner)) {
      phase = "failed"
      failure = "replaced"
    }
  }
  return {
    record: { ...record, legs, phase, ...(failure ? { failure } : {}) },
    stored,
    ...(claimError ? { claimError } : {}),
  }
}

/** The UserOp's nonce was used, but not by this record's run: a copy ran without its escrow, so nothing moved. */
async function nonceSpentElsewhere(
  record: UnstakeRecord,
  deps: UnstakeSettleDeps,
  runner: UnstakeLeg,
) {
  const next = await readUserOpNonce(deps.client, record.stakingAccount, BigInt(record.userOp.key))
  if (next <= BigInt(record.userOp.nonce)) return false
  return !(await legRan(deps, record.factory, runner.escrow, BigInt(runner.scanFrom)))
}

/** Where each queued part of `records` stands, by its finish escrow. */
export async function readTrancheStates(
  client: Pick<PublicClient, "readContract">,
  queue: Address,
  records: readonly UnstakeRecord[],
): Promise<Map<Address, UnstakeTrancheState>> {
  const open = records.flatMap((r) =>
    r.legs.filter((l) => l.kind === "finish" && !l.settled).map((l) => l.escrow),
  )
  const pending = open.length > 0 ? await readPendingRequests(client, queue, open) : new Map()
  const out = new Map<Address, UnstakeTrancheState>()
  for (const record of records) {
    for (const leg of record.legs) {
      if (leg.kind !== "finish") continue
      if (leg.settled) {
        out.set(leg.escrow, {
          state: "done",
          dai: leg.deposits.reduce((sum, d) => sum + BigInt(d.amount), 0n),
        })
        continue
      }
      const request = [...pending.entries()].find(
        ([escrow]) => escrow.toLowerCase() === leg.escrow.toLowerCase(),
      )
      out.set(
        leg.escrow,
        request ? { state: "waiting", ahead: Number(request[1].ahead) } : { state: "paying" },
      )
    }
  }
  return out
}

/** The finish escrows that hold AZTEC now: the queue paid them, and nobody has run them yet. */
export async function readPaidFinishes(
  client: Pick<PublicClient, "readContract">,
  asset: Address,
  records: readonly UnstakeRecord[],
): Promise<StakeEscrowArgs[]> {
  const out: StakeEscrowArgs[] = []
  for (const record of records) {
    for (const leg of record.legs) {
      if (leg.kind !== "finish" || leg.settled) continue
      const balance = await client.readContract({
        address: asset,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [leg.escrow],
      })
      if (balance > 0n) out.push(loadArgs(leg.args))
    }
  }
  return out
}

/** The `runWithUserOp(op, args)` call inside a relayer's transaction, whichever executor shape ran it. */
function decodeRun(
  input: Hex,
): { op: { callData: Hex; nonce: bigint }; args: StakeEscrowArgs } | undefined {
  let data = input
  for (const abi of [OperationExecutorAbi, LegacyOperationExecutorAbi] as const) {
    try {
      const outer = decodeFunctionData({ abi, data: input })
      if (outer.functionName === "execute") data = outer.args![1] as Hex
      break
    } catch {
      // Not this executor shape.
    }
  }
  try {
    const run = decodeFunctionData({ abi: StakeEscrowFactoryAbi, data })
    if (run.functionName !== "runWithUserOp") return undefined
    const [op, args] = run.args as unknown as [{ callData: Hex; nonce: bigint }, StakeEscrowArgs]
    return { op, args }
  } catch {
    return undefined
  }
}

/** The finish escrows a UserOp's batch registered. */
function registeredFinishes(callData: Hex): StakeEscrowArgs[] {
  const execute = decodeFunctionData({ abi: OxideAccountAbi, data: callData })
  if (execute.functionName !== "execute") return []
  const [batch] = decodeAbiParameters(
    [
      {
        type: "tuple[]",
        components: [{ type: "address" }, { type: "uint256" }, { type: "bytes" }],
      },
    ],
    (execute.args as readonly [Hex, Hex])[1],
  )
  const out: StakeEscrowArgs[] = []
  for (const [, , data] of batch) {
    try {
      const call = decodeFunctionData({ abi: StakeEscrowFactoryAbi, data })
      if (call.functionName === "registerFinish") out.push(call.args![0] as StakeEscrowArgs)
    } catch {
      // Not a factory call.
    }
  }
  return out
}

/** The shares a UserOp's batch moved to `leg` and queued. */
function sharesOf(callData: Hex): { now: bigint; queued: bigint[] } {
  const execute = decodeFunctionData({ abi: OxideAccountAbi, data: callData })
  const [batch] = decodeAbiParameters(
    [
      {
        type: "tuple[]",
        components: [{ type: "address" }, { type: "uint256" }, { type: "bytes" }],
      },
    ],
    (execute.args as readonly [Hex, Hex])[1],
  )
  let now = 0n
  const queued: bigint[] = []
  for (const [, , data] of batch) {
    try {
      const call = decodeFunctionData({ abi: erc20Abi, data })
      if (call.functionName === "transfer") now += call.args[1] as bigint
      continue
    } catch {
      // Not a token call.
    }
    try {
      const call = decodeFunctionData({ abi: exitQueueAbi, data })
      if (call.functionName === "request") queued.push(call.args[0] as bigint)
    } catch {
      // Not a queue call.
    }
  }
  return { now, queued }
}

const toStored = (args: StakeEscrowArgs): StoredEscrowArgs => ({
  ...args,
  receiver: getAddress(args.receiver),
  minOut: args.minOut.toString(),
  relayerTip: args.relayerTip.toString(),
})

/**
 * Rebuilds this wallet's unstakes from the factory's `LegRun` events for the staking account. A run is this wallet's
 * when its escrow's commitment is the one this wallet derives from the escrow's nonce.
 */
export async function rescanUnstakes(
  deps: UnstakeSettleDeps & { factory: Address; stakingAccount: Address; fromBlock: bigint },
  known: ReadonlySet<string>,
): Promise<UnstakeRecord[]> {
  const head = await deps.client.getBlockNumber()
  const out: UnstakeRecord[] = []
  for (let from = deps.fromBlock; from <= head; from += SCAN_WINDOW) {
    const to = from + SCAN_WINDOW - 1n < head ? from + SCAN_WINDOW - 1n : head
    const runs = await deps.client.getContractEvents({
      address: deps.factory,
      abi: StakeEscrowFactoryAbi,
      eventName: "LegRun",
      args: { account: deps.stakingAccount },
      fromBlock: from,
      toBlock: to,
    })
    for (const run of runs) {
      const escrow = getAddress(run.args.escrow!)
      if (known.has(escrow.toLowerCase()) || !run.transactionHash) continue
      const tx = await deps.client.getTransaction({ hash: run.transactionHash })
      const decoded = decodeRun(tx.input)
      if (!decoded) continue
      if (!(await isOurs(deps, decoded.args))) continue
      const block = await deps.client.getBlock({ blockNumber: run.blockNumber! })
      const moved = sharesOf(decoded.op.callData)
      const finishes = registeredFinishes(decoded.op.callData)
      const scanFrom = run.blockNumber!.toString()
      const leg = (
        kind: UnstakeLeg["kind"],
        args: StakeEscrowArgs,
        shares: bigint,
      ): UnstakeLeg => ({
        kind,
        escrow: getAddress(predictStakeEscrowAddressLocally(deps.factory, args)),
        args: toStored(args),
        shares: shares.toString(),
        quotedDai: "0",
        deposits: [],
        scanFrom,
      })
      out.push({
        id: `rescan-${escrow.toLowerCase()}`,
        startTime: Number(block.timestamp) * 1000,
        stakingAccount: deps.stakingAccount,
        factory: deps.factory,
        phase: "done",
        userOp: { key: (decoded.op.nonce >> 64n).toString(), nonce: decoded.op.nonce.toString() },
        rescanned: true,
        legs: [
          leg(
            decoded.args.route === StakeEscrowRoute.UNSTAKE ? "now" : "paid",
            decoded.args,
            moved.now,
          ),
          ...finishes.map((args, i) => leg("finish", args, moved.queued[i] ?? 0n)),
        ],
      })
    }
  }
  return out
}

async function isOurs(deps: UnstakeSettleDeps, args: StakeEscrowArgs): Promise<boolean> {
  const salt = deriveUnstakeSalts(deps.masterSecret, args.nonce).recipient
  const commitment = (await computeRecipientCommitment(salt, deps.recipient)).toString()
  return commitment.toLowerCase() === args.recipientCommitment.toLowerCase()
}
