/**
 * The L2→L1 withdrawal rail, composing the shared machinery
 * (`TokenService.exitToL1PrivateSponsored`, the session's withdrawal store and
 * tracker, `resolveWithdrawalWiring`) over the front's collaborators. The burn is
 * ClaimFPC-sponsored — the wallet has no fee service, so the FPC batch is the only fee
 * rail — and the same batch requests the burn's release from aztec-relay: once the burn is mined
 * this module only wakes the session's withdrawal tracker.
 *
 * The tracker reads the L1 through sdk readers over the tuple's portal
 * (`withdrawalRails` of the page's chain); front-core originates no contract call.
 */
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { bestEffortSync, isPasskeyRefusal, toFailure, type Failure } from "@obsidion/core/errors"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address, Hex } from "viem"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  RAIL_REGISTERED,
  assertPayoutRecipient,
  buildExecutorSwap,
  buildSwappedExecutorPayout,
  createWithdrawEventSource,
  executorPayoutAdapters,
  executorSwapMinOut,
  gasShareMinOut,
  nextOperationId,
  predictAccountAddress,
  stablecoinPayoutMinOut,
  type ObsidionAccount,
  type ObsidionWallet,
  type AlphaAuthProvider,
  type ClaimSponsorContext,
  type FpcRefuelTarget,
  type RegisteredTeeSigner,
  type TokenService,
  type WithdrawalOptions,
} from "@obsidion/sdk"
import {
  conflictingPendingTx,
  deriveBootstrapKey,
  deriveExecutorRecoverySalt,
  newWithdrawalLocalId,
  rebuildWithdrawals,
  refusedOnSend,
  resolveWithdrawalWiring,
  revivePendingWithdrawal,
  trackWithdrawalSubmission,
  type BurnTx,
  releaseRecipient,
  bestEffort,
  memoryStore,
  task,
  within,
  WalletError,
  accountKitOf,
  executorRail,
  requireEthPayoutRail,
  type AccountKit,
  type ExecutorRail,
  type MultiStepExecutorReads,
  type Page,
  type Session,
  type SponsorParts,
  requireTupleField,
  tokenMetadata,
  noteSubscribed,
  directPayout,
  assertReleaseCovered,
  burnLanding,
  measuredRelease,
  readReleaseOffer,
  releaseCharge,
  type withdrawalReads,
} from "@obsidion/front-core/headless"
import type {
  ReadonlyStore,
  Task,
  WithdrawalDeployment,
  WithdrawalRescanDeps,
  AddressScreener,
  FieldLike,
  WithdrawalProvenance,
  WithdrawalRecord,
  WithdrawalSpeedupEstimator,
  Withdrawals,
  Service,
} from "@obsidion/front-core/headless"
import { portalDomainOfToken } from "@obsidion/front-core/headless"
import { usdBalance } from "../../format"
import { runOperation, type OperationHandle } from "../../operations/operations"
import { flowCancelled } from "../../operations/flowCancelled"
import { assertWithinWithdrawalLimit } from "../../limits/withdrawalLimit"
import type { WithdrawalReceiveAsset } from "../../withdraw/withdrawAssets"

const RESCAN_BACKOFF = { baseMs: 30_000, maxMs: 10 * 60_000 }

/** Progress stages the modal's proving view renders. */
export type WithdrawStage = "building" | "proving" | "submitting"

/** What a swap route commits to at confirm: the estimate its floors sit under, which the record keeps. */
export interface SwapCommit {
  /** What the recipient receives, in the output asset's smallest unit. */
  amountOut: bigint
  /** Decimal exponent of `amountOut`. */
  decimals: number
  gasOut?: bigint
}

type RetiredExecutorReads = ReturnType<typeof withdrawalReads>

/** `tuple`'s withdrawal coordinates and the executor a burn pays, stamped on its new record. */
export function burnDeployment(
  tuple: OxideEnvTuple,
  executor: string,
): WithdrawalDeployment | undefined {
  const wiring = resolveWithdrawalWiring(tuple)
  return wiring
    ? { portal: wiring.portal, l2Token: wiring.l2Token, executor: executor as Hex }
    : undefined
}

/** How a burn settles: its sdk options, and the terms and deployment its record names. */
export interface BurnSettlement {
  withdrawal: WithdrawalOptions
  /** What the burn pays the fee jar, apart from `proverTip`. */
  withdrawalFee: bigint
  /** What the burn pays the fee jar for a faster withdrawal; 0 on a standard one. */
  proverTip: bigint
  deployment: WithdrawalDeployment | undefined
  /** What the burn's release was measured as, which sizes its relay request. */
  measuredRelease: WithdrawalRecord["measuredRelease"]
}

/** What a settlement reads: the node and the L1 behind its release offer, and a faster burn's timing. */
export type SettlementSession = Pick<Session, "wallet" | "burnDurations"> & {
  page: {
    chain: MultiStepExecutorReads &
      Pick<Page["chain"], "l1Client" | "claimBaseFee" | "portalDomain">
    speedupEstimator: Service<Pick<WithdrawalSpeedupEstimator, "estimate">>
  }
}

/**
 * How a burn from `tuple` settles. An {@link ExecutorLeg} brings its own route and terms. A burn
 * without a leg pays `recipient` directly, as {@link directPayout} reads the deployment, and names
 * what it pays for a faster withdrawal. Either pays that price to the fee jar with its fee, and its
 * release offer then carries the latency tip of a burn sent now. Call it before the record exists,
 * so a refused recipient or a bad manifest aborts with nothing persisted.
 */
export async function burnSettlement(
  session: SettlementSession,
  tuple: OxideEnvTuple,
  recipient: Address,
  route?: ExecutorLeg | { proverTip: bigint },
): Promise<BurnSettlement> {
  const { chain, speedupEstimator } = session.page
  const proverTip = route?.proverTip ?? 0n
  const wallet = await session.wallet.ready()
  const faster =
    proverTip > 0n
      ? await (await speedupEstimator.ready()).estimate(await burnLanding(session.burnDurations))
      : undefined
  const portal = requireTupleField(tuple, "portal") as Address
  const release = await readReleaseOffer({ wallet, chain }, portal, faster)
  if (route && "multiStep" in route) {
    return {
      withdrawal: { tuple, multiStep: route.multiStep, release },
      withdrawalFee: route.fee,
      proverTip,
      deployment: burnDeployment(tuple, route.multiStep.executor.address),
      measuredRelease: route.multiStep.measured,
    }
  }
  const { address, fee, rail } = await directPayout(chain, tuple)
  assertPayoutRecipient(rail.deployment.executor, recipient)
  const withdrawal = { tuple, executorPayout: { ...rail, fee: fee + proverTip }, release }
  return {
    withdrawal,
    withdrawalFee: fee,
    proverTip,
    deployment: burnDeployment(tuple, address),
    measuredRelease: measuredRelease(tuple, withdrawal),
  }
}

/** What a burn's record keeps of how it settles. */
export const settlementRecord = (settlement: BurnSettlement) =>
  ({
    withdrawalFee: settlement.withdrawalFee.toString(),
    ...(settlement.proverTip ? { proverTip: settlement.proverTip.toString() } : {}),
    deployment: settlement.deployment,
    measuredRelease: settlement.measuredRelease,
  } satisfies Partial<WithdrawalRecord>)

/** A token whose recovery events the rescan rebuilds burns from. */
export interface RescanToken {
  /** Reads the token's decimals, and registers it with its immutables before its events are read. */
  tokenService: {
    fetchTokenInformation(): Promise<{ decimals: number }>
    getTokenContract(): Promise<unknown>
  }
  /** The deployment the token belongs to, stamped on its rebuilt records; Main's live one when absent. */
  tuple?: OxideEnvTuple
  /** What the console calls this scan; the token's own symbol when absent. */
  label?: string
  /** The link whose escrow is the owner: its burn of the whole note is rebuilt as its cash-out. */
  paylink?: WithdrawalRescanDeps["paylink"]
}

/** What a session's rescans read and write beside the wallet and account each call names. */
export interface RescanDeps
  extends Pick<WithdrawalRescanDeps, "chainName" | "now">,
    Pick<Parameters<typeof createWithdrawEventSource>[0], "onSighted"> {
  store: Withdrawals
  /** Main's deployment, for a token that names none. */
  deployment(): Promise<OxideEnvTuple>
  /** An L1 token's ERC-20 symbol. */
  l1Symbol(token: Address): Promise<string>
  /** Runs the tracker over the records a rescan rebuilt. */
  wake(): void
  /** Rejects a pass that skipped a burn whose executor it could not read, after rebuilding the rest. */
  strict?: boolean
  /** The executor an older burn names, whose address on the record tells how it paid. */
  readExecutor: RetiredExecutorReads["retiredExecutorAt"]
  /** The `MultiStepExecutor` whose routes a token's burns may pay. */
  multiStepExecutor: MultiStepExecutorReads["multiStepExecutor"]
  chain: WithdrawChain
}

/**
 * Once per session and token: rebuild the records this browser lost from an account's own
 * recovery events on each token named, and wake the tracker for them. Reading the events syncs PXE
 * first, so a fresh device gets its whole history. Tokens run one at a time; a token missing from an
 * earlier call is scanned when a later call names it. A failed pass, or one that skipped a burn whose
 * executor it could not read, is dropped so a later call tries again. Resolves to the records
 * created.
 */
export function rescanWithdrawals(deps: RescanDeps, scan = rescanToken) {
  const passes = new Map<string, Promise<WithdrawalRecord[]>>()
  return async (
    wallet: ObsidionWallet,
    /** The account whose burns are read. */
    owner: string,
    tokens: RescanToken[],
  ): Promise<WithdrawalRecord[]> => {
    const rebuilt: WithdrawalRecord[] = []
    for (const token of tokens) {
      const key = token.tuple?.l2Token ?? "main"
      let pass = passes.get(key)
      if (!pass) {
        let skipped = false
        const forget = () => {
          if (passes.get(key) === made) passes.delete(key)
        }
        const skip = () => {
          skipped = true
          forget()
        }
        const made = scan(deps, wallet, owner, token, skip).then((records) => {
          if (deps.strict && skipped)
            throw new WalletError(
              "scan.incomplete",
              `rescan ${token.label ?? key} ran without every executor`,
            )
          return records
        })
        passes.set(key, made)
        made.catch(forget)
        pass = made
      }
      rebuilt.push(...(await pass))
    }
    return rebuilt
  }
}

export interface WithdrawalRescan {
  task: Task
  /** A pass read the burns of Main and of each token `assets` named. */
  rescanned: ReadonlyStore<boolean>
}

/**
 * Rebuilds the withdrawals of Main and of each token `assets` names, once per session. A failed
 * pass retries, scanning only the tokens that failed.
 */
export function withdrawalRescan(
  needs: {
    wallet: Service<ObsidionWallet>
    account: Service<ObsidionAccount>
    token: Service<TokenService>
  },
  rescan: ReturnType<typeof rescanWithdrawals>,
  assets: (account: ObsidionAccount) => Promise<RescanToken[]>,
): WithdrawalRescan {
  const rescanned = memoryStore(false)
  const rebuild = task("withdrawalRescan", {
    needs,
    after: { firstBalance: true, depositsReplayed: { whenCatchingUp: 0 } },
    every: "once",
    backoff: RESCAN_BACKOFF,
    async run({ wallet, account, token, signal }) {
      const owner = account.getAddress().toString()
      const tokens = [{ tokenService: token }, ...(await assets(account))]
      await within(rescan(wallet, owner, tokens), "withdrawalRescan", { signal })
      if (!signal.aborted) rescanned.set(true)
    },
  })
  return { task: rebuild, rescanned: rescanned.readonly }
}

/** One pass over `owner`'s burns of one token. `forget` is told of an executor whose terms did not read. */
export async function rescanToken(
  deps: RescanDeps,
  wallet: ObsidionWallet,
  owner: string,
  { tokenService, tuple, label, paylink }: RescanToken,
  forget: () => void,
): Promise<WithdrawalRecord[]> {
  const token = await tokenService.fetchTokenInformation()
  const deployment = tuple ?? (await deps.deployment())
  const wiring = resolveWithdrawalWiring(deployment)
  if (!wiring) return []
  const [executor, tokenSymbol] = await Promise.all([
    deps.multiStepExecutor(deployment),
    // The L1 token the burned amounts count, not the L2 token's own symbol.
    deps.l1Symbol(bridgeUnderlying(deployment) as Address),
  ])
  // Reading the token's events runs its sync, which needs its immutables stored in this PXE.
  await tokenService.getTokenContract()
  const rebuilt = await rebuildWithdrawals({
    source: createWithdrawEventSource({
      wallet,
      portal: await portalDomainOfToken(deps.chain, deployment.l2Token),
      accountAddress: owner,
      // Every executor the account's burns name, not only the one the bridge lists today.
      readExecutor: (address) =>
        deps
          .readExecutor(address)
          .read()
          .catch((err: unknown) => {
            forget()
            throw err
          }),
      multiStepExecutor: executor?.address as Address | undefined,
      feeJar: deployment.feeJar as Address | undefined,
      recoveryEscrowFactory: executor?.recoveryEscrowFactory as Address | undefined,
      onSighted: deps.onSighted,
    }),
    owner,
    store: deps.store,
    chainName: deps.chainName,
    now: deps.now,
    tokenSymbol,
    tokenDecimals: token.decimals,
    networkId: wallet.networkId,
    deployment: { portal: wiring.portal, l2Token: wiring.l2Token },
    paylink,
    report: ({ tokenSymbol, events, unknown, created }) =>
      console.info(
        `[withdrawGateway] rescan ${
          label ?? tokenSymbol
        }: ${events} withdrawals, ${unknown} unknown, ${created.length} rebuilt`,
      ),
  })
  // Most rebuilt burns settled long ago; until a pass reads that, their rows show in progress.
  if (rebuilt.length > 0) deps.wake()
  return rebuilt
}

/** The chain reads a withdrawal takes: the page's chain core, and its executor and co-signer reads. */
export type WithdrawChain = Page["chain"] &
  RetiredExecutorReads &
  MultiStepExecutorReads & {
    /** The co-signer of `token`'s deployment. */
    teeSignerOfToken(token: string): Promise<RegisteredTeeSigner>
  }

/** The unlocked passkey a withdrawal's recovery derives from and signs with. */
export interface WithdrawAuth {
  /** Undefined while the wallet is locked. */
  getSecretKey(): Promise<Fr | undefined>
  /** The secret and the passkey provider that signs with it; undefined while the wallet is locked. */
  sessionKeys(): Promise<{ secretKey: Fr; authProvider: AlphaAuthProvider } | undefined>
}

/** The session a withdrawal runs in: its sponsorship parts, its page's prover, chain reads and burn timing, and its passkey. */
export type WithdrawSession = Session &
  SponsorParts & {
    page: Pick<Page, "platform" | "prover" | "config"> & {
      chain: WithdrawChain
      speedupEstimator: SettlementSession["page"]["speedupEstimator"]
    }
    auth: WithdrawAuth
    oweFpcRefuel: (fpc: FpcRefuelTarget) => void
  }

export interface WithdrawDeps {
  screener: AddressScreener
  session: WithdrawSession
}
type WithdrawKit = WithdrawDeps & AccountKit

/**
 * Run a sponsored withdrawal end to end: refuse an amount over the per-withdrawal limit, screen the
 * recipient, then {@link runBurn} through the ClaimFPC batch. The record is the source of truth
 * from there: a relayer runs the release on L1 and the tracker walks the phases to `done`.
 */
export function submitSponsoredWithdrawal(
  deps: WithdrawDeps,
  recipient: Address,
  /** The burn, in DAI base units. */
  amountAtomic: bigint,
  onStage: (stage: WithdrawStage) => void,
  recipientAlias?: string,
  receiveAsset: WithdrawalReceiveAsset = "DAI",
  swap?: SwapCommit,
  proverTip = 0n,
  /** Where the recipient came from; an address the user entered when unset. */
  recipientProvenance?: WithdrawalProvenance,
): Promise<WithdrawalRecord> {
  const amount = usdBalance(formatUnits(amountAtomic, DEFAULT_DECIMALS))
  const summary = `${amount} to ${recipientAlias?.trim() || "Ethereum"}`
  return runOperation(
    deps.session,
    flowCancelled(deps.session.page.platform),
    { operationId: nextOperationId("withdraw"), flow: "withdraw", summary },
    (op) =>
      submitSponsoredWithdrawalFlow(
        op,
        deps,
        recipient,
        amountAtomic,
        onStage,
        recipientAlias,
        receiveAsset,
        swap,
        proverTip,
        recipientProvenance,
      ),
  )
}

/** A mined burn: what `markMined` stores. */
export interface BurnResult {
  txHash: string
  blockNumber: number
}

/** What a burn writes in the session it runs in. */
export type BurnSession = Pick<
  WithdrawSession,
  "withdrawals" | "operations" | "db" | "wake" | "withdrawalTracker" | "wallet" | "page"
>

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
  burn: (
    record: WithdrawalRecord,
    onTxHash: (txHash: string, tx?: BurnTx) => Promise<void>,
  ) => Promise<R>
  /** The mined amount; the seeded record's stands in when absent or rejected. */
  minedFigures?: (result: R) => Promise<{ amount: string } | undefined>
}

/**
 * What a withdrawal that never went out keeps. A passkey refusal keeps `withdrawal.failed`, with
 * its own code as the detail: a stored failure has no data, so it couldn't pick the refusal's words.
 */
export function withdrawalFailure(err: unknown): Failure {
  return err instanceof WalletError && isPasskeyRefusal(err.code)
    ? { code: "withdrawal.failed", detail: err.code }
    : toFailure(err, "withdrawal.failed")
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
      throw new WalletError(earlier ? "withdraw.earlierPending" : "withdraw.notesHeld", undefined, {
        cause: err,
        data: { txHash: conflict },
      })
    }
    const pending = refusedOnSend(err)
      ? null
      : await submission.recover(wallet.node, session.page.now())
    if (pending) {
      op.leaveToChain(pending.l2TxHash ?? submission.txHash)
      void session.wake(session.withdrawalTracker)
      return { record: pending }
    }
    // A cancel thrown from a stage callback lands before the burn: drop the seed, not fail it.
    if (flowCancelled(session.page.platform)(err)) {
      await bestEffort("unknown", store.remove(localId))
    } else {
      const failed = { phase: "failed", failure: withdrawalFailure(err) } as const
      await bestEffort("unknown", store.apply(localId, { type: "patch", fields: failed }))
    }
    throw err
  } finally {
    submission.stop()
  }
  const figures = input.minedFigures && (await bestEffort("unknown", input.minedFigures(result)))
  const mined = await bestEffort(
    "storage.unavailable",
    (async () => {
      const marked = await store.apply(localId, {
        type: "mined",
        l2TxHash: result.txHash,
        blockNumber: result.blockNumber,
        rawAmount: figures?.amount ?? record.rawAmount ?? "0",
      })
      if (!marked) throw new WalletError("withdraw.recordMissing", localId)
      return marked
    })(),
  )
  if (!mined) {
    // Mined but not recorded as such: the tracker picks it up from the stamped hash.
    op.leaveToChain(result.txHash)
    return { record: (await store.get(localId)) ?? record }
  }
  void session.wake(session.withdrawalTracker)
  return { record: mined, result }
}

/**
 * Who may recover a swap the route cannot deliver, and the secret its recovery salt derives from.
 */
export interface SwapRecoverer {
  account: Address
  secret: FieldLike
}

/**
 * A bridge-out, or an ETH or swapped payout, on the deployment's `MultiStepExecutor`, fixed before
 * the burn signs.
 */
export interface ExecutorLeg {
  /** The route the burn runs. */
  multiStep: NonNullable<WithdrawalOptions["multiStep"]>
  /** What the burn's record keeps of the route. */
  record: Partial<WithdrawalRecord>
  /** What the route pays the fee jar, in DAI, apart from `proverTip`. */
  fee: bigint
  /** What the route pays the fee jar for a faster withdrawal, in DAI; 0 on a standard one. */
  proverTip: bigint
}

/**
 * Plan an ETH payout on the executor off the quote the user confirmed: the release pays the fee
 * jar its fee and `proverTip`, swaps the rest to ETH for `recipient` at least
 * {@link executorSwapMinOut} under the quote, and opens recovery to `recoverer`'s account under a
 * salt from a fresh nonce the burn's memo carries.
 */
export function planExecutorSwapLeg(
  { deployment, fee }: ExecutorRail,
  recoverer: SwapRecoverer,
  recipient: Address,
  amount: bigint,
  commit: SwapCommit,
  proverTip: bigint,
): ExecutorLeg {
  const nonce = Fr.random().toString() as Hex
  const minOut = executorSwapMinOut(commit.amountOut)
  const wethAdapter = deployment.executor.adapters.weth as Address
  const { operation, measured } = buildExecutorSwap(deployment, {
    // The sdk sends only the operation's payload and memo, never the operation itself.
    from: AztecAddress.ZERO,
    amount,
    proverTip: 0n,
    fee: fee + proverTip,
    recipient,
    minOut,
    recovery: {
      account: recoverer.account,
      salt: deriveExecutorRecoverySalt(recoverer.secret, nonce),
    },
    nonce,
  })
  return {
    multiStep: { operation, executor: deployment.executor, measured },
    fee,
    proverTip,
    record: {
      swapOutput: "ETH",
      swapOutputDecimals: commit.decimals,
      swapEstimatedOut: commit.amountOut.toString(),
      executorSwap: {
        executor: deployment.executor.address as Address,
        nonce,
        minOut: minOut.toString(),
        wethAdapter,
      },
    },
  }
}

/**
 * Plan a USDC, USDT or gas-share payout on the executor off the quote the user confirmed: the
 * payout's floor and the gas share's each sit a buffer under the quote, and recovery opens to
 * `recoverer`'s account under a salt from a fresh nonce the burn's memo carries.
 */
export function planExecutorPayoutLeg(
  rail: ExecutorRail,
  recoverer: SwapRecoverer,
  terms: {
    output: "DAI" | "USDC" | "USDT"
    recipient: Address
    amount: bigint
    /** What the release pays the fee jar for a faster withdrawal, on top of the rail's fee. */
    proverTip: bigint
    /** DAI the release sells for ETH for the recipient. */
    daiForGas: bigint
  },
  commit: SwapCommit,
): ExecutorLeg {
  const { executor } = rail.deployment
  const { output, recipient, amount, proverTip, daiForGas } = terms
  const gasOut = daiForGas > 0n ? commit.gasOut : undefined
  if (daiForGas > 0n && gasOut === undefined) {
    throw new WalletError("withdraw.swapFeeUnavailable", "the quote names no ETH for the gas share")
  }
  const nonce = Fr.random().toString() as Hex
  const minOut = output === "DAI" ? 0n : stablecoinPayoutMinOut(commit.amountOut)
  const gas = gasOut === undefined ? undefined : { dai: daiForGas, minOut: gasShareMinOut(gasOut) }
  const charged = { ...rail, fee: rail.fee + proverTip }
  const { operation, measured } = buildSwappedExecutorPayout(charged, {
    // The sdk sends only the operation's payload and memo, never the operation itself.
    from: AztecAddress.ZERO,
    recipient,
    amount,
    proverTip: 0n,
    output,
    minOut,
    gas,
    recovery: {
      account: recoverer.account,
      salt: deriveExecutorRecoverySalt(recoverer.secret, nonce),
    },
    nonce,
  })
  return {
    multiStep: { operation, executor, recipient, measured },
    fee: rail.fee,
    proverTip,
    record: {
      stablecoinPayout: {
        executor: executor.address as Address,
        output,
        minOut: minOut.toString(),
        nonce,
        estimatedOut: commit.amountOut.toString(),
        ...(gas && {
          daiForGas: gas.dai.toString(),
          minGasOut: gas.minOut.toString(),
          estimatedGasOut: commit.gasOut?.toString(),
          wethAdapter: executor.adapters.weth as Address,
        }),
      },
    },
  }
}

/**
 * Plan a burn's leg on the deployment's executor, which refuses a deployment whose executor lacks
 * the route's adapters: a swap for ETH, a swapped payout for USDC, USDT or a gas share, and nothing
 * for DAI. Call it before the record exists, so a bad manifest aborts with nothing persisted.
 */
export async function planPayoutLeg(
  reads: Pick<WithdrawChain, "oxideTuple" | "multiStepExecutor">,
  recoverer: (tuple: OxideEnvTuple) => Promise<SwapRecoverer>,
  receiveAsset: WithdrawalReceiveAsset,
  recipient: Address,
  amount: bigint,
  commit?: SwapCommit,
  source?: OxideEnvTuple,
  proverTip = 0n,
  daiForGas = 0n,
): Promise<ExecutorLeg | undefined> {
  if (receiveAsset === "ETH") {
    const tuple = source ?? (await reads.oxideTuple.read())
    const rail = await requireEthPayoutRail(reads, tuple)
    if (!commit) throw new WalletError("withdraw.swapFeeUnavailable", receiveAsset)
    const account = await recoverer(tuple)
    return planExecutorSwapLeg(rail, account, recipient, amount, commit, proverTip)
  }
  if (receiveAsset === "DAI" && daiForGas === 0n) return undefined
  const tuple = source ?? (await reads.oxideTuple.read())
  const rail = await executorRail(
    reads,
    tuple,
    executorPayoutAdapters(receiveAsset, daiForGas > 0n),
  )
  if (!rail) {
    throw new WalletError("config.invalid", `this deployment does not pay out ${receiveAsset}`)
  }
  if (!commit) throw new WalletError("withdraw.swapFeeUnavailable", receiveAsset)
  const terms = { output: receiveAsset, recipient, amount, proverTip, daiForGas }
  return planExecutorPayoutLeg(rail, await recoverer(tuple), terms, commit)
}

async function submitSponsoredWithdrawalFlow(
  op: OperationHandle,
  deps: WithdrawDeps,
  recipient: Address,
  amount: bigint,
  onStage: (stage: WithdrawStage) => void,
  /** User label for the recipient; shown by the sheet and the activity row. */
  recipientAlias?: string,
  receiveAsset: WithdrawalReceiveAsset = "DAI",
  /**
   * The simulation the user confirmed: the route's floors sit under it, and the record keeps its
   * estimate for the detail sheet. Required for a swap route.
   */
  swapCommit?: SwapCommit,
  /** What a faster withdrawal costs, paid to the fee jar out of the burn. */
  proverTip = 0n,
  recipientProvenance?: WithdrawalProvenance,
): Promise<WithdrawalRecord> {
  onStage("building")
  const kit = { ...deps, ...(await accountKitOf(deps.session)) }
  assertWithinWithdrawalLimit(amount, await deps.session.page.chain.currentTxAmountCap.read())
  const ctx = await burnContext(kit, recipient)
  const leg = await planPayoutLeg(
    deps.session.page.chain,
    (tuple) => sessionSwapRecoverer(deps.session, tuple),
    receiveAsset,
    recipient,
    amount,
    swapCommit,
    ctx.tuple,
    proverTip,
  )
  const burn = {
    recipient,
    recipientAlias,
    recipientProvenance,
    amount,
    leg,
    proverTip,
  }
  return (await runSponsoredBurn(op, kit, ctx, burn, onStage)).record
}

/**
 * Screens `recipient` at the commit point, before any record or burn exists. A screener throw
 * (verdict unknown) also aborts: fail closed. For a swap or an unwrap the burn pays an executor, so
 * this screen on the address the funds end at is the only meaningful one.
 */
export async function assertRecipientAllowed(
  screener: AddressScreener,
  recipient: Address,
  chainId?: number,
): Promise<void> {
  const verdict = await screener.screen(recipient, chainId)
  if (verdict.compliant) return
  const reason = verdict.reason?.message
  throw reason
    ? new WalletError("withdraw.addressRefused", reason, { data: { reason } })
    : new WalletError("withdraw.addressBlocked")
}

/**
 * What a sponsored burn to `recipient` settles against, read before any record exists. A
 * bridge-out names `chainId`, the chain its recipient is screened on.
 */
export async function burnContext(deps: WithdrawKit, recipient: Address, chainId?: number) {
  await assertRecipientAllowed(deps.screener, recipient, chainId)

  const token = await deps.tokenService.fetchTokenInformation()
  const sponsor = await deps.session.page.sponsors.context(deps, RAIL_REGISTERED)

  const { chain } = deps.session.page
  const tuple = await chain.oxideTuple.read()
  const unit = await tokenMetadata({ chain }, bridgeUnderlying(tuple) as Address)
  return { tokenSymbol: unit.symbol, tokenDecimals: token.decimals, sponsor, tuple }
}

export type BurnContext = Awaited<ReturnType<typeof burnContext>>

export interface SponsoredBurnInput {
  recipient: Address
  recipientAlias?: string
  /** Where the recipient came from; an address the user entered when unset. */
  recipientProvenance?: WithdrawalProvenance
  /** Atomic units of the wallet asset the burn removes. */
  amount: bigint
  /** The burn's route; without one it pays `recipient` directly. */
  leg?: ExecutorLeg
  /** What a direct burn pays for a faster withdrawal, out of the burn; a leg names its own. */
  proverTip?: bigint
}

/**
 * One sponsored burn through {@link runBurn}, then the sponsor bookkeeping once mined. A burn whose
 * release request the sponsored allowance cannot pay is refused before its record exists. `mined`
 * is false for a burn left to the chain.
 */
export async function runSponsoredBurn(
  op: OperationHandle,
  deps: WithdrawKit,
  { tokenSymbol, tokenDecimals, sponsor, tuple }: BurnContext,
  input: SponsoredBurnInput,
  onStage: (stage: WithdrawStage) => void,
): Promise<{ record: WithdrawalRecord; mined: boolean }> {
  const { recipient, recipientAlias, amount, leg } = input
  const route = leg?.record ?? {}
  const release = releaseRecipient({ recipient, ...route })
  const settlement = await burnSettlement(
    deps.session,
    tuple,
    release,
    leg ?? { proverTip: input.proverTip ?? 0n },
  )
  const { withdrawal } = settlement
  const burn = {
    from: deps.account.getAddress(),
    recipient: EthAddress.fromString(release),
    amount,
  }
  const charge = releaseCharge(deps.wallet, sponsor, tuple, burn, withdrawal)
  await assertReleaseCovered(deps, sponsor, charge)

  const { record, result } = await runBurn({
    op,
    session: deps.session,
    record: {
      recipient,
      recipientProvenance: input.recipientProvenance ?? "saved-recipient",
      recipientAlias: recipientAlias?.trim() || undefined,
      amount: formatUnits(amount, tokenDecimals),
      rawAmount: amount.toString(),
      ...settlementRecord(settlement),
      tokenSymbol,
      tokenDecimals,
      phase: "submitting",
      startTime: deps.session.page.now(),
      ...route,
    },
    burn: (_record, onTxHash) => {
      onStage("proving")
      return deps.tokenService.exitToL1PrivateSponsored(
        burn.recipient,
        amount.toString(),
        sponsor,
        {
          operationId: op.operationId,
          onTxHash,
          userAccount: deps.account,
          useRawAmount: true,
          withdrawal,
        },
      )
    },
    minedFigures: async (burned) => ({ amount: burned.amount.toString() }),
  })
  if (!result) return { record, mined: false }
  onStage("submitting")
  noteSponsoredMine(deps, sponsor)
  return { record, mined: true }
}

/** A sponsored burn mined: the subscription and the FPC's fuel are noted; nothing after the mine fails the burn. */
export function noteSponsoredMine(
  deps: Parameters<typeof noteSubscribed>[0] &
    Pick<AccountKit, "wallet" | "contractService"> & {
      session: Pick<WithdrawSession, "oweFpcRefuel">
    },
  sponsor: ClaimSponsorContext,
): void {
  bestEffortSync(
    "sponsorship.unnoted",
    () => {
      if (sponsor.subscribe) noteSubscribed(deps, sponsor)
      deps.session.oweFpcRefuel({ address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact })
    },
    undefined,
  )
}

/** This wallet's Oxide account and its secret: the one handed in, else the unlocked passkey secret. */
export async function sessionSwapRecoverer(
  session: {
    auth: Pick<WithdrawAuth, "getSecretKey">
    page: { chain: Pick<WithdrawChain, "l1Client"> }
  },
  tuple: OxideEnvTuple,
  secret?: Fr,
): Promise<SwapRecoverer> {
  const msk = secret ?? (await session.auth.getSecretKey())
  if (!msk) throw new WalletError("account.unlockWithPasskey")
  const account = await predictAccountAddress(
    session.page.chain.l1Client(),
    requireTupleField(tuple, "accountFactory") as Address,
    deriveBootstrapKey(msk).address,
  )
  return { account, secret: msk }
}
