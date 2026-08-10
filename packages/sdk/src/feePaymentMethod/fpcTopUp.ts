/**
 * The wallet-side trigger machinery for FPC funding (oxide's fpc_funding.md design): on L1, the
 * OxidePortal skims a small funding fee into an `FPCFunder`, which permissionlessly swaps the pool
 * to AZTEC and deposits it to the ClaimFPC through the canonical Fee Juice Portal using the oxide
 * constant claim secret (`PORTAL_CONSTANT_SECRET = 0`). The L2 leg is the FPC's own
 * `claim_fee_juice(amount, message_leaf_index)` — callable by anyone, redirectable by no one — and
 * this module gives the frontend the three pieces of its auto-trigger:
 *
 *   - `isFpcBalanceLow` — is the FPC's Fee Juice balance under the top-up threshold?
 *   - `findPendingFeeJuiceDeposit` — the oldest constant-secret portal deposit addressed to the FPC.
 *   - `buildFpcTopUpTx` — the sponsored `claim_fee_juice` batch, with the FPC paying for its own
 *     top-up (there is deliberately no funded operator account anywhere in this pipeline).
 */
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecNode } from "@aztec/aztec.js/node"
import { getFeeJuiceBalance } from "@aztec/aztec.js/utils"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  ContractArtifact,
  FunctionCall,
  FunctionSelector,
  FunctionType,
  encodeArguments,
} from "@aztec/stdlib/abi"
import type { ExecutionPayload } from "@aztec/stdlib/tx"
import { PORTAL_CONSTANT_SECRET_HASH } from "@oxide/oxide-lib/oxide_constants.gen.js"
import { parseAbiItem, toHex, type Address, type Hex, type PublicClient } from "viem"
import { claimFpcSponsoredFee } from "./claimFpcBatchGas.js"
import { buildClaimSponsorPayload } from "./claimSponsoredCall.js"

const CLAIM_FEE_JUICE_FN = "claim_fee_juice"

/** `IFeeJuicePortal.depositToAztecPublic`'s event — one log per L1 Fee Juice deposit. */
const DEPOSIT_TO_AZTEC_PUBLIC_EVENT = parseAbiItem(
  "event DepositToAztecPublic(bytes32 indexed to, uint256 amount, bytes32 secretHash, bytes32 key, uint256 index)",
)

/** Only deposits made with the oxide constant secret are claimable by `claim_fee_juice`. */
const CONSTANT_SECRET_HASH: Hex = toHex(PORTAL_CONSTANT_SECRET_HASH, { size: 32 })

// Public RPCs cap eth_getLogs ranges (commonly 10k blocks or less), so scans are chunked and the
// unanchored scan is budget-bounded. FPCFunder deposits are recent by construction — every pool
// cycle deposits the whole accumulated balance — so a bounded recent window is the common case.
const SCAN_CHUNK_BLOCKS = 9_000n
const SCAN_CHUNK_BUDGET = 40

/** Read the FPC's Fee Juice balance (protocol FeeJuice `balances` public storage) and compare. */
export async function isFpcBalanceLow(
  node: AztecNode,
  fpc: AztecAddress,
  thresholdFj: bigint,
): Promise<boolean> {
  return (await getFeeJuiceBalance(fpc, node)) < thresholdFj
}

/** One `DepositToAztecPublic` log addressed to the FPC, as `claim_fee_juice` consumes it. */
export interface PendingFeeJuiceDeposit {
  amount: bigint
  leafIndex: bigint
}

/**
 * The OLDEST Fee Juice Portal deposit addressed to `fpc` (constant-secret deposits only), or
 * undefined when the scanned window has none.
 *
 * "Pending" is best-effort: whether a deposit was already claimed is an L2-private fact (the
 * FeeJuice contract nullifies the L1→L2 message), so L1 alone cannot tell. Callers therefore treat
 * a failed claim of the returned deposit as BENIGN (someone claimed it first) and retry later.
 * That is also why the selection is oldest-first, not newest-first: retries then walk the deposit
 * history forward deterministically via `afterLeafIndex`, whereas newest-first would keep chasing
 * the head and strand every older unclaimed deposit forever.
 *
 * `afterLeafIndex` is the caller's cursor: only deposits with a strictly greater message leaf
 * index are returned. Advance it past a deposit once its claim landed (or failed as
 * already-claimed) so the next scan does not return the same message again.
 *
 * `fromBlock` anchors the scan (e.g. the portal's deployment block). Without it, the scan walks
 * backward from the head in capped chunks under a fixed budget and returns the oldest match in
 * the covered window — enough for the trigger's purpose, where a missed ancient deposit only means
 * a later caller claims it.
 */
export async function findPendingFeeJuiceDeposit(
  publicClient: PublicClient,
  feeJuicePortal: Address,
  fpc: AztecAddress,
  opts: { fromBlock?: bigint; afterLeafIndex?: bigint } = {},
): Promise<PendingFeeJuiceDeposit | undefined> {
  const to = fpc.toString() as Hex

  const oldestIn = async (
    fromBlock: bigint,
    toBlock: bigint,
  ): Promise<PendingFeeJuiceDeposit | undefined> => {
    const logs = await publicClient.getLogs({
      address: feeJuicePortal,
      event: DEPOSIT_TO_AZTEC_PUBLIC_EVENT,
      args: { to },
      fromBlock,
      toBlock,
    })
    for (const log of logs) {
      const { amount, secretHash, index } = log.args
      if (amount === undefined || index === undefined) continue
      if (secretHash !== CONSTANT_SECRET_HASH) continue
      if (opts.afterLeafIndex !== undefined && index <= opts.afterLeafIndex) continue
      // Logs come block-ascending, so the first eligible entry is the oldest in this range.
      return { amount, leafIndex: index }
    }
    return undefined
  }

  const head = await publicClient.getBlockNumber()

  // Anchored: chunk forward from the anchor; the first non-empty chunk holds the oldest match.
  if (opts.fromBlock !== undefined) {
    for (let from = opts.fromBlock; from <= head; from += SCAN_CHUNK_BLOCKS) {
      const chunkEnd = from + SCAN_CHUNK_BLOCKS - 1n
      const match = await oldestIn(from, chunkEnd < head ? chunkEnd : head)
      if (match) return match
    }
    return undefined
  }

  // Unanchored: walk backward under the budget, remembering the oldest match seen — a match in an
  // older chunk always supersedes one found nearer the head.
  let oldest: PendingFeeJuiceDeposit | undefined
  let end = head
  for (let i = 0; i < SCAN_CHUNK_BUDGET; i++) {
    const from = end >= SCAN_CHUNK_BLOCKS ? end - SCAN_CHUNK_BLOCKS + 1n : 0n
    const match = await oldestIn(from, end)
    if (match) oldest = match
    if (from === 0n) break
    end = from - 1n
  }
  return oldest
}

export interface FpcTopUpCallOpts {
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
  /** The deposit's logged amount — the message content binds it, so a wrong value cannot claim. */
  amount: bigint
  /** The deposit's logged message leaf index (`DepositToAztecPublic.index`). */
  messageLeafIndex: bigint
}

/** The `claim_fee_juice` call — a batched leg of a sponsored tx (whitelisted BY_SELF). */
export async function buildFpcTopUpCall(opts: FpcTopUpCallOpts): Promise<FunctionCall> {
  const abi = opts.fpcArtifact.functions.find((f) => f.name === CLAIM_FEE_JUICE_FN)
  if (!abi) throw new Error(`ClaimFPC artifact has no "${CLAIM_FEE_JUICE_FN}" function`)
  return FunctionCall.from({
    name: abi.name,
    to: opts.fpcAddress,
    selector: await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters),
    type: FunctionType.PRIVATE,
    isStatic: false,
    hideMsgSender: false,
    args: encodeArguments(abi, [opts.amount, new Fr(opts.messageLeafIndex)]),
    returnTypes: abi.returnTypes,
  })
}

export interface FpcTopUpTxOpts extends FpcTopUpCallOpts {
  /**
   * A user already subscribed to this FPC: the `sponsor` entrypoint pops their SubscriptionNote
   * (spending one daily use on the top-up). Because the note chain serializes a user's sponsored
   * txs, do not race this against another sponsored op of the same user — the loser fails on the
   * note's nullifier. A lost race, like an already-claimed message, is benign: retry later.
   */
  user: AztecAddress
}

/**
 * The sponsored FPC top-up transaction: a `sponsor` batch whose only leg is the FPC's own
 * `claim_fee_juice(amount, message_leaf_index)` — the FPC pays the fee for its own refuel.
 * Send with `{ from: NO_FROM, additionalScopes: [fpcAddress, user], fee }`.
 */
export async function buildFpcTopUpTx(
  opts: FpcTopUpTxOpts,
): Promise<{ payload: ExecutionPayload; fee: ReturnType<typeof claimFpcSponsoredFee> }> {
  const call = await buildFpcTopUpCall(opts)
  const payload = await buildClaimSponsorPayload({
    fpcAddress: opts.fpcAddress,
    fpcArtifact: opts.fpcArtifact,
    user: opts.user,
    innerCalls: [call],
  })
  return { payload, fee: claimFpcSponsoredFee([call]) }
}

/** The BY_SELF whitelist selector for `claim_fee_juice`, for config builders. */
export async function claimFeeJuiceSelector(fpcArtifact: ContractArtifact): Promise<Fr> {
  const abi = fpcArtifact.functions.find((f) => f.name === CLAIM_FEE_JUICE_FN)
  if (!abi) throw new Error(`ClaimFPC artifact has no "${CLAIM_FEE_JUICE_FN}" function`)
  return (await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)).toField()
}
