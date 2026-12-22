import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { bestEffortSync, isPasskeyRefusal, toFailure, type Failure } from "@obsidion/core/errors"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address, Hex, PublicClient } from "viem"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  RAIL_REGISTERED,
  buildExecutorSwap,
  createWithdrawEventSource,
  executorSwapMinOut,
  nextOperationId,
  predictAccountAddress,
  stablecoinPayoutMinOut,
  type ObsidionAccount,
  type ObsidionWallet,
  type SwappedStablecoinPayout,
  type AlphaAuthProvider,
  type ClaimSponsorContext,
  type FpcRefuelTarget,
  type RegisteredTeeSigner,
  type TokenService,
  type WithdrawalExecutor,
  type WithdrawalOptions,
} from "@obsidion/sdk"
import {
  conflictingPendingTx,
  deriveBootstrapKey,
  deriveStablecoinPayoutRecoverySalt,
  deriveSwapEscrowRecoverySalt,
  newWithdrawalLocalId,
  rebuildWithdrawals,
  refusedOnSend,
  resolveWithdrawalWiring,
  revivePendingWithdrawal,
  trackWithdrawalSubmission,
  type BurnTx,
  withdrawalRecipients,
  bestEffort,
  memoryStore,
  task,
  within,
  WalletError,
  accountKitOf,
  requireEthPayoutRail,
  type AccountKit,
  type ExecutorRail,
  type MultiStepExecutorReads,
  type ExecutorReads,
  type Page,
  type Session,
  type SponsorParts,
  requireTupleField,
  tokenMetadata,
  noteSubscribed,
  withdrawalExecutorFee,
  type WithdrawalPayout,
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

export type WithdrawStage = "building" | "proving" | "submitting"

export interface SwapCommit {
  relayerTip: bigint
  amountOut: bigint
  decimals: number
  gasOut?: bigint
}

export function burnCharges(
  leg: { record: Partial<WithdrawalRecord> } | undefined,
  executorFee: bigint,
): { withdrawalFee: bigint; relayerTip: bigint } {
  const { withdrawalFee, relayerTip } = leg?.record ?? {}
  return {
    withdrawalFee: withdrawalFee === undefined ? executorFee : BigInt(withdrawalFee),
    relayerTip: relayerTip === undefined ? WITHDRAW_RELAYER_TIP : BigInt(relayerTip),
  }
}

export async function currentDeployment(
  tuple: OxideEnvTuple,
  payout: WithdrawalPayout,
): Promise<WithdrawalDeployment | undefined> {
  const wiring = resolveWithdrawalWiring(tuple)
  if (!wiring) return undefined
  const executor =
    payout === "stablecoin"
      ? (requireTupleField(tuple, "stablecoinWithdrawalExecutor") as Hex)
      : wiring.plainWithdrawalExecutor
  return { portal: wiring.portal, l2Token: wiring.l2Token, executor }
}

export function burnPayout(legs: { multiStep?: unknown }): WithdrawalPayout {
  return legs.multiStep ? "plain" : "stablecoin"
}

export interface RescanToken {
  tokenService: Pick<TokenService, "fetchTokenInformation" | "getTokenContract">
  tuple?: OxideEnvTuple
  readExecutor?: (executor: Address) => Promise<WithdrawalExecutor>
  label?: string
  partial?: boolean
}

export interface RescanDeps
  extends Pick<WithdrawalRescanDeps, "keep" | "chainName" | "now">,
    Pick<Parameters<typeof createWithdrawEventSource>[0], "onSighted"> {
  store: Withdrawals
  deployment(): Promise<OxideEnvTuple>
  l1Symbol(token: Address): Promise<string>
  wake(): void
  strict?: boolean
  readExecutor: ExecutorReads["withdrawalExecutorAt"]
  multiStepExecutor: MultiStepExecutorReads["multiStepExecutor"]
  chain: WithdrawChain
}

export function rescanWithdrawals(deps: RescanDeps, scan = rescanToken) {
  const passes = new Map<string, Promise<WithdrawalRecord[]>>()
  return async (
    wallet: ObsidionWallet,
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
          if (token.partial || (deps.strict && skipped))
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
  rescanned: ReadonlyStore<boolean>
}

export function withdrawalRescan(
  needs: {
    wallet: Service<ObsidionWallet>
    account: Service<ObsidionAccount>
    token: Service<TokenService>
  },
  rescan: ReturnType<typeof rescanWithdrawals>,
  shares: (account: ObsidionAccount) => Promise<RescanToken[]>,
): WithdrawalRescan {
  const rescanned = memoryStore(false)
  const rebuild = task("withdrawalRescan", {
    needs,
    after: { firstBalance: true, depositsReplayed: { whenCatchingUp: 0 } },
    every: "once",
    backoff: RESCAN_BACKOFF,
    async run({ wallet, account, token, signal }) {
      const owner = account.getAddress().toString()
      const tokens = [{ tokenService: token }, ...(await shares(account))]
      await within(rescan(wallet, owner, tokens), "withdrawalRescan", { signal })
      if (!signal.aborted) rescanned.set(true)
    },
  })
  return { task: rebuild, rescanned: rescanned.readonly }
}

async function rescanToken(
  deps: RescanDeps,
  wallet: ObsidionWallet,
  owner: string,
  {
    tokenService,
    tuple,
    label,
    readExecutor = (address) => deps.readExecutor(address, "plain").read(),
  }: RescanToken,
  forget: () => void,
): Promise<WithdrawalRecord[]> {
  const token = await tokenService.fetchTokenInformation()
  const deployment = tuple ?? (await deps.deployment())
  const wiring = resolveWithdrawalWiring(deployment)
  if (!wiring) return []
  const [executor, tokenSymbol] = await Promise.all([
    deps.multiStepExecutor(deployment),
    deps.l1Symbol(bridgeUnderlying(deployment) as Address),
  ])
  await tokenService.getTokenContract()
  const rebuilt = await rebuildWithdrawals({
    source: createWithdrawEventSource({
      wallet,
      portal: await portalDomainOfToken(deps.chain, deployment.l2Token),
      accountAddress: owner,
      readExecutor: (address) =>
        readExecutor(address).catch((err: unknown) => {
          forget()
          throw err
        }),
      multiStepExecutor: executor?.address as Address | undefined,
      feeJar: deployment.feeJar as Address | undefined,
      onSighted: deps.onSighted,
    }),
    store: deps.store,
    keep: deps.keep,
    chainName: deps.chainName,
    now: deps.now,
    tokenSymbol,
    tokenDecimals: token.decimals,
    networkId: wallet.networkId,
    deployment: { portal: wiring.portal, l2Token: wiring.l2Token },
    report: ({ tokenSymbol, events, unknown, created, savingsMoves }) =>
      console.info(
        `[withdrawGateway] rescan ${
          label ?? tokenSymbol
        }: ${events} withdrawals, ${unknown} unknown, ${
          created.length
        } rebuilt (${savingsMoves} Savings moves)`,
      ),
  })
  if (rebuilt.length > 0) deps.wake()
  return rebuilt
}

export type WithdrawChain = Page["chain"] &
  ExecutorReads &
  MultiStepExecutorReads & {
    teeSignerOfToken(token: string): Promise<RegisteredTeeSigner>
  }

export interface WithdrawAuth {
  getSecretKey(): Promise<Fr | undefined>
  sessionKeys(): Promise<{ secretKey: Fr; authProvider: AlphaAuthProvider } | undefined>
}

export type WithdrawSession = Session &
  SponsorParts & {
    page: Pick<Page, "platform" | "prover" | "config"> & { chain: WithdrawChain }
    auth: WithdrawAuth
    oweFpcRefuel: (fpc: FpcRefuelTarget) => void
  }

export interface WithdrawDeps {
  screener: AddressScreener
  session: WithdrawSession
}
type WithdrawKit = WithdrawDeps & AccountKit

export function submitSponsoredWithdrawal(
  deps: WithdrawDeps,
  recipient: Address,
  amountAtomic: bigint,
  onStage: (stage: WithdrawStage) => void,
  recipientAlias?: string,
  receiveAsset: WithdrawalReceiveAsset = "DAI",
  swap?: SwapCommit,
  proverTip = 0n,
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

export interface BurnResult {
  txHash: string
  blockNumber: number
}

export type BurnSession = Pick<
  WithdrawSession,
  "withdrawals" | "operations" | "db" | "wake" | "withdrawalTracker" | "wallet" | "page"
>

export interface BurnInput<R extends BurnResult> {
  op: OperationHandle
  session: BurnSession
  record: Omit<WithdrawalRecord, "localId" | "operationId">
  localId?: string
  onSeeded?: (record: WithdrawalRecord) => Promise<void>
  burn: (
    record: WithdrawalRecord,
    onTxHash: (txHash: string, tx?: BurnTx) => Promise<void>,
  ) => Promise<R>
  minedFigures?: (result: R) => Promise<{ amount: string; relayerTip: string } | undefined>
}

export function withdrawalFailure(err: unknown): Failure {
  return err instanceof WalletError && isPasskeyRefusal(err.code)
    ? { code: "withdrawal.failed", detail: err.code }
    : toFailure(err, "withdrawal.failed")
}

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
        relayerTip: figures?.relayerTip ?? record.relayerTip,
      })
      if (!marked) throw new WalletError("withdraw.recordMissing", localId)
      return marked
    })(),
  )
  if (!mined) {
    op.leaveToChain(result.txHash)
    return { record: (await store.get(localId)) ?? record }
  }
  void session.wake(session.withdrawalTracker)
  return { record: mined, result }
}

export interface SwapRecoverer {
  account: Address
  secret: FieldLike
}

export function withdrawalOptions(l1: PublicClient, tuple: OxideEnvTuple): WithdrawalOptions {
  return { tuple, l1 }
}

export function payoutOptions(
  l1: PublicClient,
  tuple: OxideEnvTuple,
  stablecoin?: StablecoinLeg,
): WithdrawalOptions {
  return { ...withdrawalOptions(l1, tuple), stablecoin: stablecoin?.payout ?? { route: "DAI" } }
}

export interface StablecoinLeg {
  payout: SwappedStablecoinPayout
  estimatedOut: bigint
  estimatedGasOut?: bigint
}

export async function planStablecoinLeg(
  recoverer: (tuple: OxideEnvTuple) => Promise<SwapRecoverer>,
  output: "DAI" | "USDC" | "USDT",
  commit: SwapCommit | undefined,
  tuple: OxideEnvTuple,
  daiForGas = 0n,
): Promise<StablecoinLeg> {
  if (!commit) throw new WalletError("withdraw.swapFeeUnavailable", output)
  const nonce = Fr.random().toString() as Hex
  const { account, secret } = await recoverer(tuple)
  return {
    payout: {
      route: output,
      minOut: output === "DAI" ? 0n : stablecoinPayoutMinOut(commit.amountOut),
      ...(daiForGas > 0n ? { daiForGas } : {}),
      recovery: { account, salt: deriveStablecoinPayoutRecoverySalt(secret, nonce) },
      nonce,
    },
    estimatedOut: commit.amountOut,
    ...(daiForGas > 0n && commit.gasOut !== undefined ? { estimatedGasOut: commit.gasOut } : {}),
  }
}

export interface ExecutorSwapLeg {
  multiStep: NonNullable<WithdrawalOptions["multiStep"]>
  record: Partial<WithdrawalRecord>
}

export function planExecutorSwapLeg(
  { deployment, fee }: ExecutorRail,
  recoverer: SwapRecoverer,
  recipient: Address,
  amount: bigint,
  commit: SwapCommit,
  proverTip: bigint,
): ExecutorSwapLeg {
  const nonce = Fr.random().toString() as Hex
  const minOut = executorSwapMinOut(commit.amountOut)
  const wethAdapter = deployment.executor.adapters.weth as Address
  const { operation } = buildExecutorSwap(deployment, {
    from: AztecAddress.ZERO,
    amount,
    proverTip,
    relayerTip: commit.relayerTip,
    fee,
    recipient,
    minOut,
    recovery: {
      account: recoverer.account,
      salt: deriveSwapEscrowRecoverySalt(recoverer.secret, nonce),
    },
    nonce,
  })
  return {
    multiStep: { operation, executor: deployment.executor },
    record: {
      withdrawalFee: fee.toString(),
      relayerTip: "0",
      swapOutput: "ETH",
      swapOutputDecimals: commit.decimals,
      swapRelayerTip: commit.relayerTip.toString(),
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

export type PlannedLeg = ExecutorSwapLeg | StablecoinLeg

export async function planPayoutLeg(
  reads: Pick<WithdrawChain, "oxideTuple" | "withdrawalExecutorAt" | "multiStepExecutor">,
  recoverer: (tuple: OxideEnvTuple) => Promise<SwapRecoverer>,
  receiveAsset: WithdrawalReceiveAsset,
  recipient: Address,
  amount: bigint,
  commit?: SwapCommit,
  source?: OxideEnvTuple,
  proverTip = 0n,
  daiForGas = 0n,
): Promise<PlannedLeg | undefined> {
  if (receiveAsset === "ETH") {
    const tuple = source ?? (await reads.oxideTuple.read())
    const rail = await requireEthPayoutRail(reads, tuple)
    if (!commit) throw new WalletError("withdraw.swapFeeUnavailable", receiveAsset)
    const [account, deployment] = await Promise.all([
      recoverer(tuple),
      currentDeployment(tuple, "plain"),
    ])
    const leg = planExecutorSwapLeg(rail, account, recipient, amount, commit, proverTip)
    const executor = rail.deployment.executor.address as Hex
    return {
      ...leg,
      record: { ...leg.record, ...(deployment && { deployment: { ...deployment, executor } }) },
    }
  }
  if (receiveAsset === "DAI" && daiForGas === 0n) return undefined
  return planStablecoinLeg(
    recoverer,
    receiveAsset,
    commit,
    source ?? (await reads.oxideTuple.read()),
    daiForGas,
  )
}

export function splitLeg(leg: PlannedLeg | undefined): {
  stablecoin?: StablecoinLeg
  options?: Pick<WithdrawalOptions, "multiStep">
  record?: Partial<WithdrawalRecord>
} {
  if (!leg) return {}
  if ("multiStep" in leg) return { options: { multiStep: leg.multiStep }, record: leg.record }
  return { stablecoin: leg }
}

export function stablecoinRecordFields(leg: StablecoinLeg | undefined): Partial<WithdrawalRecord> {
  if (!leg) return {}
  const { route, minOut, daiForGas, nonce } = leg.payout
  return {
    stablecoinPayout: {
      output: route,
      minOut: minOut.toString(),
      ...(daiForGas ? { daiForGas: daiForGas.toString() } : {}),
      nonce,
      estimatedOut: leg.estimatedOut.toString(),
      ...(leg.estimatedGasOut !== undefined
        ? { estimatedGasOut: leg.estimatedGasOut.toString() }
        : {}),
    },
  }
}

async function submitSponsoredWithdrawalFlow(
  op: OperationHandle,
  deps: WithdrawDeps,
  recipient: Address,
  amount: bigint,
  onStage: (stage: WithdrawStage) => void,
  recipientAlias?: string,
  receiveAsset: WithdrawalReceiveAsset = "DAI",
  swapCommit?: SwapCommit,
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
    ...splitLeg(leg),
    proverTip,
  }
  return (await runSponsoredBurn(op, kit, ctx, burn, onStage)).record
}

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
  recipientProvenance?: WithdrawalProvenance
  amount: bigint
  stablecoin?: StablecoinLeg
  record?: Partial<WithdrawalRecord>
  options?: Partial<WithdrawalOptions>
  proverTip?: bigint
}

async function sponsoredExit(l1: PublicClient, tuple: OxideEnvTuple, input: SponsoredBurnInput) {
  const { recipient, amount } = input
  const seed = { recipient, ...input.record }
  const settles = input.options?.multiStep
    ? withdrawalOptions(l1, tuple)
    : payoutOptions(l1, tuple, input.stablecoin)
  return {
    l1Recipient: EthAddress.fromString(withdrawalRecipients(seed).release),
    amount: seed.rawAmount ?? amount.toString(),
    withdrawal: { ...settles, ...input.options },
    proverTip: input.proverTip,
  }
}

export async function runSponsoredBurn(
  op: OperationHandle,
  deps: WithdrawKit,
  { tokenSymbol, tokenDecimals, sponsor, tuple }: BurnContext,
  input: SponsoredBurnInput,
  onStage: (stage: WithdrawStage) => void,
): Promise<{ record: WithdrawalRecord; mined: boolean }> {
  const { recipient, recipientAlias, amount } = input
  const payout = burnPayout({ ...input.options })
  const [exit, withdrawalFee, deployment] = await Promise.all([
    sponsoredExit(deps.session.page.chain.l1Client(), tuple, input),
    withdrawalExecutorFee(deps.session.page.chain, tuple, payout),
    currentDeployment(tuple, payout),
  ])

  const { record, result } = await runBurn({
    op,
    session: deps.session,
    record: {
      recipient,
      recipientProvenance: input.recipientProvenance ?? "saved-recipient",
      recipientAlias: recipientAlias?.trim() || undefined,
      amount: formatUnits(amount, tokenDecimals),
      rawAmount: amount.toString(),
      relayerTip: WITHDRAW_RELAYER_TIP.toString(),
      ...(withdrawalFee ? { withdrawalFee: withdrawalFee.toString() } : {}),
      ...(exit.proverTip ? { proverTip: exit.proverTip.toString() } : {}),
      tokenSymbol,
      tokenDecimals,
      phase: "submitting",
      startTime: deps.session.page.now(),
      deployment,
      ...stablecoinRecordFields(input.stablecoin),
      ...input.record,
    },
    burn: (_record, onTxHash) => {
      onStage("proving")
      return deps.tokenService.exitToL1PrivateSponsored(exit.l1Recipient, exit.amount, sponsor, {
        operationId: op.operationId,
        onTxHash,
        userAccount: deps.account,
        useRawAmount: true,
        withdrawal: exit.withdrawal,
        proverTip: exit.proverTip,
      })
    },
    minedFigures: async (burned) => ({
      amount: burned.amount.toString(),
      relayerTip: input.record?.relayerTip ?? WITHDRAW_RELAYER_TIP.toString(),
    }),
  })
  if (!result) return { record, mined: false }
  onStage("submitting")
  noteSponsoredMine(deps, sponsor)
  return { record, mined: true }
}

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
      if (sponsor.subscribe) noteSubscribed(deps, sponsor.fpcAddress, sponsor.railId)
      deps.session.oweFpcRefuel({ address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact })
    },
    undefined,
  )
}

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
