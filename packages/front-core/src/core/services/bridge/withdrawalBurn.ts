/**
 * The L2→L1 burn behind every exit, and the ClaimFPC-sponsored withdrawal over it. Once a burn is
 * mined, oxide's relayer finalizes on L1 and the session's withdrawal tracker walks the record's
 * phases; the sdk sends the burn, and nothing here calls a contract.
 */
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  planSwapOnWithdraw,
  predictAccountAddress,
  type ClaimSponsorContext,
  type FpcRefuelTarget,
  type ObsidionAccount,
  type ObsidionWallet,
  type SwapEscrowArgs,
  type SwapEscrowOutput,
  type SwapOnWithdrawPlan,
  type SwapSimulation,
  type TokenService,
  type WithdrawalOptions,
} from "@obsidion/sdk"
import { formatUnits, type Address, type Hex, type PublicClient } from "viem"
import type { Database } from "../../../engine/database"
import { isFlowCancelled, type OperationHandle } from "../../../engine/operationRun"
import type { Operations } from "../../../engine/operations"
import type { Prover } from "../../../engine/prover"
import type { Task } from "../../../engine/runtime"
import type { Service } from "../../../engine/service"
import {
  revivePendingWithdrawal,
  trackWithdrawalSubmission,
} from "../../../engine/withdrawalTracker"
import { withdrawalFailure } from "../../../engine/withdrawalTransition"
import { newWithdrawalLocalId, type Withdrawals } from "../../../engine/withdrawals"
import { signAccountDigestWithPasskey, type AccountPasskey } from "../../../oxide/accountSignature"
import type { ChainFacts } from "../../../oxide/chainFacts"
import {
  deriveBootstrapKey,
  deriveSwapEscrowRecoverySalt,
  type FieldLike,
} from "../../../oxide/oxideAccountKeys"
import type { OxideL1Reader } from "../../../oxide/oxideRegistration"
import { requireTupleField } from "../../../oxide/oxideTupleField"
import { sponsorshipRefusal } from "../../sponsorship/refusal"
import type { BurnResult } from "../moves/types"
import type { AddressScreener } from "../screening/PredicateScreeningService"
import { conflictingPendingTx, PendingTxConflictError } from "../transactions/trackSubmission"
import type { WithdrawalDeployment, WithdrawalRecord } from "./types"
import { withdrawalExecutorFee, type ExecutorReads } from "./withdrawalExecutor"
import { withdrawalRecipients } from "./withdrawalRecipients"
import { resolveWithdrawalWiring } from "./withdrawalWiring"

/** Progress stages the modal's proving view renders. */
export type WithdrawStage = "building" | "proving" | "submitting"

/** What a swap route commits to at confirm: the tip the escrow pays, and the estimate the record keeps. */
export type SwapCommit = Pick<SwapSimulation, "relayerTip" | "amountOut" | "decimals"> &
  Partial<Pick<SwapSimulation, "gasOut">>

/** The live deployment's withdrawal coordinates and executor, stamped on every new record. */
export async function currentDeployment(
  tuple: OxideEnvTuple,
): Promise<WithdrawalDeployment | undefined> {
  const wiring = resolveWithdrawalWiring(tuple)
  return wiring
    ? { portal: wiring.portal, l2Token: wiring.l2Token, executor: wiring.plainWithdrawalExecutor }
    : undefined
}

/** What a burn writes in the session it runs in. */
export interface BurnSession {
  wallet: Service<ObsidionWallet>
  withdrawals: Withdrawals
  operations: Operations
  db: Database
  page: { now(): number; prover: Pick<Prover, "progress"> }
  wake(task: Task): unknown
  withdrawalTracker: Task
}

export interface BurnInput<R extends BurnResult> {
  op: OperationHandle
  session: BurnSession
  /** The record seeded before the burn is sent, so a reload mid-prove finds it. */
  record: Omit<WithdrawalRecord, "localId" | "operationId">
  /** The row key a caller chose ahead of the seed, one no row holds yet; a fresh one otherwise. */
  localId?: string
  /** Runs once the record is seeded, before the burn: records of the caller's own ride the seed. */
  onSeeded?: (record: WithdrawalRecord) => Promise<void>
  /**
   * Signs, proves and sends the burn off the persisted record; resolves on the L2 receipt. Hands
   * `onTxHash` to the sdk, which awaits it before the node takes the burn.
   */
  burn: (record: WithdrawalRecord, onTxHash: (txHash: string) => Promise<void>) => Promise<R>
  /** The mined amount and tip; the seeded record's figures stand in when absent or rejected. */
  minedFigures?: (result: R) => Promise<{ amount: string; relayerTip: string } | undefined>
  /** Whether the batch spends the account's registered allowance, so its exhaustion is the account's; true when absent. */
  ownAllowance?: boolean
}

/**
 * The one burn sequence behind every L2→L1 exit. Seeds the withdrawal record and runs the burn,
 * which saves its hash on the record before the node takes it. A burn that may still land is
 * returned unmined, left to the chain and the tracker (`result` absent). One a node refused because
 * a burn it holds spends the same notes drops its seed and puts that earlier withdrawal back to
 * pending. One that never went out drops its seed on a cancel and is marked `failed` otherwise,
 * then rethrows. A mined burn is marked mined and wakes the tracker; nothing after the mine
 * fails the record, so callers keep their own bookkeeping off it too.
 */
export async function runBurn<R extends BurnResult>(
  input: BurnInput<R>,
): Promise<{ record: WithdrawalRecord; result?: R }> {
  const { op, session } = input
  const wallet = await session.wallet.ready()
  const { withdrawals: store, operations, db } = session
  await store.ready
  const localId = input.localId ?? newWithdrawalLocalId(session.page.now())
  const record = await store.create({
    ...input.record,
    localId,
    operationId: op.operationId,
    networkId: wallet.networkId,
  })
  const submission = trackWithdrawalSubmission(
    session.page.prover.progress,
    store,
    localId,
    op.operationId,
    {
      db,
      operations,
    },
  )
  let result: R
  try {
    await input.onSeeded?.(record)
    result = await input.burn(record, submission.stamp)
  } catch (err) {
    // The node refused this burn because one it holds spends the same notes, so this one never
    // went out. When that one is an earlier withdrawal, it is pending again, whatever it read.
    const conflict = conflictingPendingTx(err)
    if (conflict) {
      await bestEffort("unknown", store.remove(localId))
      const earlier = await bestEffort("unknown", revivePendingWithdrawal(store, conflict))
      if (earlier) void session.wake(session.withdrawalTracker)
      throw new PendingTxConflictError(
        conflict,
        earlier
          ? "An earlier withdrawal of these funds is still pending. It is back in your activity."
          : "These funds are held by a transaction that is still pending. Try again once it finishes.",
        err,
      )
    }
    const pending = await submission.recover(wallet.node)
    if (pending) {
      op.leaveToChain(pending.l2TxHash ?? submission.txHash)
      void session.wake(session.withdrawalTracker)
      return { record: pending }
    }
    // A cancel thrown from a stage callback lands before the burn: drop the seed, not fail it.
    if (isFlowCancelled(err)) {
      await bestEffort("unknown", store.remove(localId))
    } else {
      const refusal = sponsorshipRefusal(err, input.ownAllowance ?? true)
      const failure = refusal
        ? { code: refusal }
        : withdrawalFailure(err instanceof Error ? err.message : "Withdrawal failed")
      const failed = { phase: "failed", failure } as const
      await bestEffort("unknown", store.apply(localId, { type: "patch", fields: failed }))
    }
    throw err
  } finally {
    submission.stop()
  }
  const figures = await input.minedFigures?.(result).catch(() => undefined)
  let mined: WithdrawalRecord
  try {
    const marked = await store.apply(localId, {
      type: "mined",
      l2TxHash: result.txHash,
      blockNumber: result.blockNumber,
      rawAmount: figures?.amount ?? record.rawAmount ?? "0",
      relayerTip: figures?.relayerTip ?? record.relayerTip,
    })
    if (!marked) throw new WalletError("invariant", `no withdrawal record ${localId}`)
    mined = marked
  } catch (err) {
    // Mined but not recorded as such: the tracker picks it up from the stamped hash.
    console.warn("[withdrawalBurn] burn mined; its record could not be updated:", err)
    op.leaveToChain(result.txHash)
    return { record: (await store.get(localId)) ?? record }
  }
  void session.wake(session.withdrawalTracker)
  return { record: mined, result }
}

/** The swap leg, fully built during planning: the plan the record persists and the burn pays. */
export interface SwapOnWithdrawLeg {
  source: { portal: string; l2Token: string }
  output: SwapEscrowOutput
  plan: SwapOnWithdrawPlan
  /** The factory the escrow address was derived from; stored so a later exit targets the same one. */
  factory: Address
}

/**
 * Who may recover a swap escrow the route cannot deliver, and the secret its recovery salt derives
 * from.
 */
export interface SwapRecoverer {
  account: Address
  secret: FieldLike
}

/** A recoverer that also signs as its account, as a recovery's signature asks. */
export interface SigningRecoverer extends SwapRecoverer {
  signAccount: (account: Address, digest: Hex) => Promise<Hex>
}

/** This wallet's Oxide account, predicted under the tuple's factory from the bootstrap key of `secret`. */
export async function walletSwapRecoverer(
  l1: PublicClient,
  tuple: OxideEnvTuple,
  secret: FieldLike,
): Promise<SwapRecoverer> {
  const account = await predictAccountAddress(
    l1,
    requireTupleField(tuple, "accountFactory") as Address,
    deriveBootstrapKey(secret).address,
  )
  return { account, secret }
}

/** `recoverer`, signing as an account with that account's installed `passkey`. */
export function passkeySigningRecoverer(
  { account, secret }: SwapRecoverer,
  signer: {
    reader: Pick<OxideL1Reader, "getCode" | "readAuthKeys">
    chainId: number
    passkey?: AccountPasskey
  },
): SigningRecoverer {
  return {
    account,
    secret,
    signAccount: (signerAccount, hash) =>
      signAccountDigestWithPasskey({ ...signer, account: signerAccount, hash }),
  }
}

/**
 * Plan the swap leg of a burn. A non-DAI output, or any output with a gas swap, burns to oxide's
 * counterfactual SwapEscrow instead of the recipient; the sdk pairs the escrow's swap with the
 * release in the Broadcaster call riding the burn tx, so a mined burn implies a mined broadcast. Call it before the record exists, so a
 * bad manifest aborts with nothing persisted and the escrow args land on the record before the
 * burn is sent.
 * Undefined for DAI without a gas swap.
 */
export async function planSwapLeg(
  reads: Pick<ChainFacts, "oxideTuple"> & ExecutorReads,
  /** Who can take the escrow back on the deployment the leg uses. */
  recoverer: (tuple: OxideEnvTuple) => Promise<SwapRecoverer>,
  receiveAsset: SwapEscrowOutput,
  recipient: Address,
  amount: bigint,
  commit?: SwapCommit,
  source?: OxideEnvTuple,
  /** Must match the burn's, which the escrow's funding is net of. */
  proverTip = 0n,
  /** DAI the escrow swaps to ETH for the recipient: with it, even DAI rides an escrow. */
  daiForGas = 0n,
): Promise<SwapOnWithdrawLeg | undefined> {
  if (receiveAsset === "DAI" && daiForGas === 0n) return undefined
  if (!commit)
    throw new WalletError("bridge.quoteFailed", "Swap fee unavailable. Withdraw DAI instead.")
  const tuple = source ?? (await reads.oxideTuple.read())
  requireTupleField(tuple, "l2Broadcaster")
  const swapEscrowFactoryV2 = requireTupleField(tuple, "swapEscrowFactoryV2") as Address
  const nonce = Fr.random().toString() as Hex
  const [{ account, secret }, withdrawalFee] = await Promise.all([
    recoverer(tuple),
    withdrawalExecutorFee(reads, tuple),
  ])
  const plan = planSwapOnWithdraw({
    swapEscrowFactoryV2,
    output: receiveAsset,
    l1Recipient: recipient,
    amount,
    withdrawalFee,
    withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
    proverTip,
    relayerTip: commit.relayerTip,
    daiForGas,
    recovery: { account, salt: deriveSwapEscrowRecoverySalt(secret, nonce) },
    nonce,
  })

  return {
    output: receiveAsset,
    source: { portal: tuple.portal, l2Token: tuple.l2Token },
    plan,
    factory: swapEscrowFactoryV2,
  }
}

/** How a burn from `tuple` settles over `l1`: the deployment, and the swap leg the burn pays. */
export function withdrawalOptions(
  l1: PublicClient,
  tuple: OxideEnvTuple,
  swap?: SwapOnWithdrawLeg,
): WithdrawalOptions {
  return { tuple, l1, ...(swap ? { swap: swap.plan } : {}) }
}

/** What a swap leg writes on the record before its burn is sent, plus the confirm-time quote for the detail sheet. */
export function swapRecordFields(
  swap: SwapOnWithdrawLeg | undefined,
  quote?: SwapCommit,
): Partial<WithdrawalRecord> {
  if (!swap) return {}
  return {
    swapOutput: swap.output,
    swapEscrow: swap.plan.escrow,
    swapEscrowFactory: swap.factory,
    swapEscrowLayout: "v2",
    swapRecoveryCommitment: swap.plan.escrowArgs.recoveryCommitment,
    swapNonce: swap.plan.escrowArgs.nonce,
    swapRelayerTip: swap.plan.escrowArgs.relayerTip.toString(),
    ...gasRecordFields(swap.plan.escrowArgs),
    swapEstimatedOut: quote?.amountOut.toString(),
    swapOutputDecimals: quote?.decimals,
    ...(quote?.gasOut ? { swapEstimatedGasOut: quote.gasOut.toString() } : {}),
  }
}

function gasRecordFields(args: SwapEscrowArgs): Partial<WithdrawalRecord> {
  return {
    ...(args.daiForGas > 0n ? { swapDaiForGas: args.daiForGas.toString() } : {}),
    ...(args.minEthForGas > 0n ? { swapMinEthForGas: args.minEthForGas.toString() } : {}),
  }
}

/** A batch on `sponsor` mined: notes its subscription and its FPC's fuel; never throws. */
export type SponsorMined = (sponsor: ClaimSponsorContext) => void

/** What the platform notes once a sponsored batch mines: the subscription it landed, and its FPC's fuel. */
export interface SponsorNotes {
  subscribed: (fpcAddress: ClaimSponsorContext["fpcAddress"], railId: number) => void
  oweFpcRefuel: (fpc: FpcRefuelTarget) => void
}

/** Notes a batch mined on `sponsor`. A failed note only warns, so nothing after the mine fails it. */
export function noteSponsoredBatch(
  notes: SponsorNotes,
  sponsor: ClaimSponsorContext,
  what: string,
): void {
  try {
    if (sponsor.subscribe) notes.subscribed(sponsor.fpcAddress, sponsor.railId)
    notes.oweFpcRefuel({ address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact })
  } catch (err) {
    console.warn(`[withdrawGateway] ${what} mined; sponsor bookkeeping failed:`, err)
  }
}

/** What a sponsored withdrawal burns through: the account and its token, the session, and the page's reads. */
export interface WithdrawKit {
  screener: AddressScreener
  account: ObsidionAccount
  tokenService: Pick<TokenService, "fetchTokenInformation" | "exitToL1PrivateSponsored">
  session: BurnSession
  chain: Pick<ChainFacts, "oxideTuple" | "tokenMetadata"> & ExecutorReads
  /** The L1 the burn's release is planned over. */
  l1(): PublicClient
  /** The ClaimFPC context of the account's next batch on the registered rail. */
  sponsor(): Promise<ClaimSponsorContext>
  sponsorMined: SponsorMined
}

/**
 * What a sponsored burn to `recipient` settles against, read before any record exists. A
 * bridge-out names `chainId`, the chain its recipient is screened on.
 */
export async function burnContext(kit: WithdrawKit, recipient: Address, chainId?: number) {
  // Re-screen at the commit point, before any record or burn exists: oxide's relayer enforces
  // the same policy at batching time, where a blocked recipient means a burned-but-never-
  // finalized withdrawal. A screener throw (verdict unknown) also aborts — fail closed. For a
  // swap withdrawal the burn recipient is a fresh counterfactual escrow, so this screen on the
  // swap-output recipient is the only meaningful one.
  const verdict = await kit.screener.screen(recipient, chainId)
  if (!verdict.compliant) {
    const reason = verdict.reason?.message
    throw reason
      ? new WalletError("sweep.addressRefused", reason, { data: { reason } })
      : new WalletError("sweep.addressBlocked", "This address can't receive withdrawals")
  }

  const token = await kit.tokenService.fetchTokenInformation()
  const sponsor = await kit.sponsor()

  const tuple = await kit.chain.oxideTuple.read()
  const unit = await kit.chain.tokenMetadata(bridgeUnderlying(tuple) as Address).read()
  return {
    tokenSymbol: unit.symbol,
    tokenDecimals: token.decimals,
    sponsor,
    tuple,
    deployment: await currentDeployment(tuple),
  }
}

export type BurnContext = Awaited<ReturnType<typeof burnContext>>

export interface SponsoredBurnInput {
  recipient: Address
  recipientAlias?: string
  /** Atomic units of the wallet asset the burn removes. */
  amount: bigint
  /** The planned swap leg and the quote it was confirmed on; both absent for a direct DAI burn. */
  swap?: SwapOnWithdrawLeg
  swapCommit?: SwapCommit
  /** Laid over the record and the sdk options every sponsored burn shares. */
  record?: Partial<WithdrawalRecord>
  options?: Partial<WithdrawalOptions>
  /** Paid to the first prover of the burn's checkpoint, out of the burn. */
  proverTip?: bigint
}

/** What a sponsored burn hands the sdk, off the fields its record is seeded with. */
function sponsoredExit(l1: PublicClient, tuple: OxideEnvTuple, input: SponsoredBurnInput) {
  const { recipient, amount, swap } = input
  const seed = { recipient, ...swapRecordFields(swap), ...input.record }
  return {
    l1Recipient: EthAddress.fromString(withdrawalRecipients(seed).release),
    amount: seed.rawAmount ?? amount.toString(),
    withdrawal: { ...withdrawalOptions(l1, tuple, swap), ...input.options },
    proverTip: input.proverTip,
  }
}

/**
 * One sponsored burn through {@link runBurn}, then the sponsor bookkeeping once mined. `mined` is
 * false for a burn left to the chain.
 */
export async function runSponsoredBurn(
  op: OperationHandle,
  kit: WithdrawKit,
  { tokenSymbol, tokenDecimals, sponsor, tuple, deployment }: BurnContext,
  input: SponsoredBurnInput,
  onStage: (stage: WithdrawStage) => void,
): Promise<{ record: WithdrawalRecord; mined: boolean }> {
  const { recipient, recipientAlias, amount, swap, swapCommit } = input
  const exit = sponsoredExit(kit.l1(), tuple, input)
  const withdrawalFee = await withdrawalExecutorFee(kit.chain, tuple)

  const { record, result } = await runBurn({
    op,
    session: kit.session,
    record: {
      recipient,
      recipientProvenance: "saved-recipient",
      recipientAlias: recipientAlias?.trim() || undefined,
      amount: formatUnits(amount, tokenDecimals),
      rawAmount: amount.toString(),
      relayerTip: WITHDRAW_RELAYER_TIP.toString(),
      ...(withdrawalFee ? { withdrawalFee: withdrawalFee.toString() } : {}),
      ...(exit.proverTip ? { proverTip: exit.proverTip.toString() } : {}),
      tokenSymbol,
      tokenDecimals,
      phase: "submitting",
      startTime: Date.now(),
      deployment,
      ...swapRecordFields(swap, swapCommit),
      ...input.record,
    },
    burn: (_record, onTxHash) => {
      onStage("proving")
      return kit.tokenService.exitToL1PrivateSponsored(exit.l1Recipient, exit.amount, sponsor, {
        operationId: op.operationId,
        onTxHash,
        userAccount: kit.account,
        useRawAmount: true,
        withdrawal: exit.withdrawal,
        proverTip: exit.proverTip,
      })
    },
    minedFigures: async (burned) => ({
      amount: burned.amount.toString(),
      relayerTip: WITHDRAW_RELAYER_TIP.toString(),
    }),
  })
  if (!result) return { record, mined: false }
  onStage("submitting")
  kit.sponsorMined(sponsor)
  return { record, mined: true }
}
