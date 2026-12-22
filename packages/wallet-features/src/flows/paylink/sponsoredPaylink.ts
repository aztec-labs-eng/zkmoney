import { bestEffortSync, diagnosticText, WalletError } from "@obsidion/core/errors"
import { readPaylinkSource } from "./paylinkSource"
import { paylinkRowUrl, paylinkShareUrl } from "../shortLinks"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { TxHash } from "@aztec-labs/aztec.js/tx"
import { formatUnits, getAddress, parseUnits, type Address, type Hex } from "viem"
import type { Network } from "@obsidion/sdk"
import {
  type AddressScreener,
  allowanceCovers,
  bestEffort,
  broadcastAttemptEnded,
  type BurnTx,
  cacheFreshClaim,
  canCancelAt,
  type Chain,
  chainOf,
  type ChainSession,
  committedProverTip,
  createRegistrationBroadcaster,
  currentRegistration,
  deriveAllowanceState,
  goldenTicketCoverage,
  latestChainSeconds,
  linkIdFor,
  linkIdOf,
  linkMadeBy,
  type LinkOrigins,
  loadedRegistrations,
  loadRecords,
  newWithdrawalLocalId,
  noteSubscribed,
  type OperationKind,
  owePaylinkClaim,
  parseEscrowAmount,
  paylinkAmountBucket,
  paylinkIdentity,
  type PaylinkLifecycleEvent,
  paylinkPh,
  type PaylinkRecord,
  type PaylinkRecovery,
  paylinkWindows,
  type PendingRegistrationRecord,
  quoteExpired,
  readPaylinkNote,
  recordBurnDuration,
  refundRuns,
  registrationBroadcastCalls,
  reportPaylinkClaims,
  type CheckpointedTip,
  type Database,
  type Page,
  type ReadonlyStore,
  type Session,
  type SubmissionTracker,
  type TokenInTxService,
  trackSubmission,
  trackWithdrawalSubmission,
  TxInFlightError,
  upsertSavedL1WalletContact,
  type PlatformTelemetry,
  type WalletPlatform,
  withdrawalAmounts,
  withdrawalExecutorFee,
  withdrawalRecipients,
  type WithdrawalRecord,
  within,
  type Write,
  type PageChainCore,
  paylinkWindowRevert,
  isPaylinkAlreadySpentRevert,
  isPaylinkWindowRevert,
} from "@obsidion/front-core/headless"
import {
  RAIL_REGISTERED,
  RAIL_VOUCHER,
  PaylinkService,
  type ContractService,
  encodePaylinkInline,
  decodePaylinkInline,
  nextOperationId,
  paylinkVoucherUses,
  readClaimFpcAllowance,
  UnknownRailError,
  ClaimBatchFullError,
  type ClaimSponsorContext,
  type ObsidionAccount,
  type PaylinkNoteView,
  type PaylinkParams,
  type PreauthorizedIntents,
  type ObsidionWallet,
  type RegisteredTeeSigner,
  type TokenService,
  type TxHashCallback,
  type WithdrawalOptions,
} from "@obsidion/sdk"
import {
  DEFAULT_CONTRACTS,
  PAYLINK_GRACE_PERIOD_SECONDS,
  PAYLINK_MIN_CLAIM_WINDOW_SECONDS,
  SECONDS_IN_A_DAY,
  tokenDecimalsForNetwork,
  WITHDRAW_RELAYER_TIP,
} from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { registrationOffer, signedSchedule } from "../../registration/registrationAsk"
import {
  runBackgroundOperation,
  runOperation,
  type OperationHandle,
} from "../../operations/operations"
import { claimWindowRevertCode } from "../../paylink/claimWindowRevert"
import { flowCancelled } from "../../operations/flowCancelled"
import { findHistoricTuple, historicTokenContext } from "../migration/historicTokenContext"
import { assertWithinWithdrawalLimit } from "../../limits/withdrawalLimit"
import { runLinkBurn } from "./linkBurn"
import type { WithdrawalReceiveAsset } from "../../withdraw/withdrawAssets"
import {
  burnCharges,
  burnPayout,
  currentDeployment,
  payoutOptions,
  planPayoutLeg,
  splitLeg,
  stablecoinRecordFields,
  sessionSwapRecoverer,
  runBurn,
  withdrawalFailure,
  withdrawalOptions,
  type SwapCommit,
  type PlannedLeg,
  type WithdrawAuth,
  type WithdrawSession,
  type WithdrawStage,
} from "../withdraw/withdrawGateway"
import { planBridgeLeg, type BridgeOutChoice } from "../withdraw/bridgeOut"
import type { BridgeOutReads } from "../withdraw/bridgeOutQuote"
import type { PageChain } from "../pageChain"
import type { CreateStage, LinkFlavor, PaymentLink } from "../../paylink/types"
import {
  registrationBroadcastPayload,
  type RegistrationBroadcastStores,
  type RegistrationRebuildFront,
} from "../broadcasts/registrationExecutor"
import { ownBroadcast } from "../broadcasts/oweSentBroadcast"

export const DEFAULT_CLAIM_WINDOW_DAYS = 30
const NOTE_READ_TIMEOUT_MS = 20_000
const TOKEN_CHECK_TIMEOUT_MS = 15_000
const SENDER_TAG_CHECK_TIMEOUT_MS = 5_000
const VOUCHER_CHECK_TIMEOUT_MS = 8_000
const REGISTRATION_VOUCHER_CHECK_TIMEOUT_MS = 30_000
export const PUBLISH_SETTLE_MS = 60_000
const CLAIM_PREPARE_TIMEOUT_MS =
  NOTE_READ_TIMEOUT_MS + REGISTRATION_VOUCHER_CHECK_TIMEOUT_MS + PUBLISH_SETTLE_MS

const CLAIM_BATCHES_REGISTRATION_BROADCAST = true

export interface SponsoredPaylinkDeps {
  rollupAddress: string
  session: PaylinkSession
  account?: ObsidionAccount
  tokenService?: TokenService
  teeSigner?: RegisteredTeeSigner
}

export type ReadyPaylinkDeps = Required<SponsoredPaylinkDeps> & Chain

type PayerDeps = Pick<SponsoredPaylinkDeps, "account" | "tokenService" | "teeSigner"> & {
  session: ChainSession & Pick<PaylinkSession, "account" | "token" | "teeSigner">
}

export async function readyPaylinkDeps<D extends PayerDeps>(
  deps: D,
): Promise<D & Chain & Required<Omit<PayerDeps, "session">>> {
  const { session } = deps
  const account = deps.account ?? (session.account && (await session.account.ready()))
  const tokenService = deps.tokenService ?? (session.token && (await session.token.ready()))
  if (!account || !tokenService) throw new WalletError("wallet.notReady", "no account session")
  const teeSigner = deps.teeSigner ?? (await session.teeSigner.ready())
  return { ...deps, ...(await chainOf(session)), account, tokenService, teeSigner }
}

export interface LinkPage {
  config: Page["config"] & Parameters<typeof isRetiredLink>[1]
  platform: Pick<WalletPlatform, "links">
}

export interface ViewLinkDeps {
  session: { page: LinkPage & { chain: Pick<PageChain, "resolveTag" | "paylinkTuple"> } }
  wallet: ObsidionWallet
  contractService: ContractService
  account?: ObsidionAccount
}

export interface CheckpointedTipPage {
  checkpointedTip: Pick<CheckpointedTip, "read">
}

export const PENDING_DEPOSITS_KEY = "webwallet.pendingDeposits"

export interface PendingDepositsDevice {
  pendingDeposits: string | null
}

interface PendingDeposit {
  leafIndex: string
  amount: string
  recipient: string
  messageSecret: string
}

function service(deps: ReadyPaylinkDeps): PaylinkService {
  return new PaylinkService(
    deps.wallet,
    deps.account,
    deps.tokenService,
    deps.contractService,
    deps.teeSigner,
  )
}

function readPendingDeposits(device: PendingDepositsDevice): PendingDeposit[] {
  try {
    const parsed = JSON.parse(device.pendingDeposits ?? "[]")
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function hasPendingDeposits(device: PendingDepositsDevice): boolean {
  return readPendingDeposits(device).length > 0
}

export async function redeemPendingDeposits(
  session: Pick<PaylinkSession, "database" | "device">,
  deps: ReadyPaylinkDeps,
): Promise<void> {
  const pending = readPendingDeposits(session.device.get())
  if (pending.length === 0) return
  const remaining: PendingDeposit[] = []
  let failure: unknown
  for (const dep of pending) {
    const redeemed = await deps.tokenService
      .claimSweptDeposit({
        inboxIndex: BigInt(dep.leafIndex),
        amount: BigInt(dep.amount),
        recipient: AztecAddress.fromStringUnsafe(dep.recipient),
        sharedSecretSalt: Fr.fromHexString(dep.messageSecret),
      })
      .then(
        () => true,
        (e: unknown) => {
          if (/already|dedup/i.test(diagnosticText(e))) return true
          failure ??= e
          return false
        },
      )
    if (!redeemed) remaining.push(dep)
  }
  await session.database.write(async (w) => w.put(PENDING_DEPOSITS_KEY, JSON.stringify(remaining)))
  if (failure !== undefined) {
    throw new WalletError("paylink.depositUnredeemed", `${remaining.length} parked`, {
      cause: failure,
    })
  }
}

async function linkToken(
  deps: ReadyPaylinkDeps,
  amount: bigint | undefined,
): Promise<TokenInTxService> {
  const token = await deps.tokenService.fetchTokenInformation()
  return {
    symbol: token.symbol,
    name: token.name,
    address: token.address,
    logo: "",
    decimals: token.decimals,
    hasUnknownAmount: amount === undefined,
  }
}

type Payout = Extract<OperationKind, { kind: "paylink-claim" | "paylink-refund" }>

async function payout(
  deps: ReadyPaylinkDeps,
  kind: Payout["kind"],
  params: PaylinkParams,
  amount: bigint | undefined,
): Promise<Payout> {
  return {
    kind,
    payload: {
      networkId: deps.wallet.networkId.toLowerCase(),
      token: await linkToken(deps, amount),
      amountAtomic: String(amount ?? 0n),
      flavor: params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct",
      linkId: linkIdFor(params),
    },
  }
}

async function startPayout(
  op: OperationHandle,
  deps: ReadyPaylinkDeps,
  kind: Payout["kind"],
  params: PaylinkParams,
  amount: bigint | undefined,
): Promise<void> {
  await op.transfer(await payout(deps, kind, params, amount))
}

export async function claimNote(
  op: OperationHandle,
  deps: ReadyPaylinkDeps,
  params: PaylinkParams,
  read: Promise<PaylinkNoteView | undefined>,
): Promise<PaylinkNoteView | undefined> {
  try {
    return await read
  } catch (e) {
    if (
      e instanceof WalletError &&
      (e.code === "paylink.termsMismatch" || e.code === "paylink.deploymentUnavailable")
    )
      await startPayout(op, deps, "paylink-claim", params, undefined)
    throw e
  }
}

function linkSummary(amount: string | number | null | undefined): string {
  return amount == null ? "Paylink" : `$${amount} paylink`
}

export type LinkStores = Pick<Session, "paylinks" | "operations" | "db"> & {
  page: Pick<Page, "now"> & { platform: Pick<WalletPlatform, "passkey"> }
}

export type PaylinkPage = Page &
  WithdrawSession["page"] &
  LinkPage & { chain: BridgeOutReads & Pick<PageChain, "paylinkTuple"> }

export type PaylinkSession = Pick<
  Session,
  | "paylinks"
  | "operations"
  | "db"
  | "withdrawals"
  | "owedClaims"
  | "burnDurations"
  | "contacts"
  | "wake"
  | "withdrawalTracker"
> &
  Pick<Session, "wallet" | "contractService" | "account" | "token" | "teeSigner"> &
  Omit<RegistrationBroadcastStores, "device"> & {
    page: PaylinkPage
    auth: WithdrawAuth
    database: Database
    device: ReadonlyStore<PendingDepositsDevice & { passkeyMap: string | null }>
    holdBroadcast(address: string): () => void
    registrationFront: RegistrationRebuildFront
  }

type PaylinkRowFields = Pick<
  PaylinkRecord,
  "fallbackSecret" | "fromClaimable" | "untilClaimable" | "refundableUntil" | "paylink"
> & { payToEmailSecret: string }

export type LinkDraft = Omit<PaylinkRecord, "id" | keyof PaylinkRowFields>

async function linkOfOperation(
  { paylinks }: LinkStores,
  operationId: string,
): Promise<PaylinkRecord | undefined> {
  const [link] = await loadRecords(paylinks.where("operation", operationId.toLowerCase()))
  return link
}

async function writing<T>(
  { operations, paylinks, db }: LinkStores,
  fn: (w: Write) => Promise<T>,
): Promise<T> {
  await Promise.all([operations.ready, paylinks.ready])
  return db.write(fn)
}

export async function savePreparedLink(
  stores: LinkStores,
  draft: LinkDraft,
  fields: PaylinkRowFields,
): Promise<void> {
  const { paylinks } = stores
  const id = linkIdOf({ ...draft, ...fields })
  await writing(stores, async (w) => {
    if (await paylinks.get(id, w)) await paylinks.remove(id, w)
    await paylinks.put({ ...draft, ...fields, id }, w)
  })
}

export function saveLinkTxHash(stores: LinkStores, operationId: string) {
  return async (txHash: string): Promise<void> => {
    const { operations, paylinks } = stores
    const link = await linkOfOperation(stores, operationId)
    await writing(stores, async (w) => {
      const held = link && ((await paylinks.apply(link.id, { type: "sent", txHash }, w)) ?? link)
      const sent = await operations.apply(operationId, { type: "sent", txHash }, w)
      if (!sent || held?.txHash !== txHash)
        throw new WalletError("invariant", "paylink create: no record for its hash")
    })
  }
}

export async function fundLink(
  stores: LinkStores,
  operationId: string,
  paylink: string,
): Promise<void> {
  const fund = async () => {
    const link = await linkOfOperation(stores, operationId)
    if (link) await stores.paylinks.apply(link.id, { type: "funded", paylink })
  }
  await bestEffort("unknown", fund())
}

async function dropCancelledLink(
  stores: LinkStores,
  operationId: string,
  error: unknown,
): Promise<void> {
  if (!stores.page.platform.passkey.isCancelled(error)) return
  const drop = async () => {
    const link = await linkOfOperation(stores, operationId)
    if (link && !link.txHash) await writing(stores, (w) => stores.paylinks.remove(link.id, w))
  }
  await bestEffort("unknown", drop())
}

export async function paylinkFailure(
  stores: LinkStores,
  operationId: string,
  error: unknown,
  submission: Pick<SubmissionTracker, "survived">,
  node: Parameters<SubmissionTracker["survived"]>[0],
): Promise<unknown> {
  const inFlight = await submission.survived(node)
  if (inFlight) return new TxInFlightError(inFlight, error)
  await dropCancelledLink(stores, operationId, error)
  return error
}

function claimWindowFailure(error: unknown): unknown {
  const code = claimWindowRevertCode(paylinkWindowRevert(error))
  return code ? new WalletError(code, undefined, { cause: error }) : error
}

async function createdLink(
  { paylinks }: LinkStores,
  params: PaylinkParams,
  account?: string,
  w?: Write,
): Promise<PaylinkRecord | undefined> {
  const link = await paylinks.get(linkIdFor(params), w)
  return link && (account === undefined || link.obsidionAccountAddress === account)
    ? link
    : undefined
}

export async function markLinkClaimed(
  stores: LinkStores,
  params: PaylinkParams,
  account: string,
): Promise<void> {
  const link = await createdLink(stores, params, account)
  if (!link) return
  await stores.paylinks.apply(link.id, {
    type: "claimed",
    at: stores.page.now(),
    epoch: link.reorgEpoch,
    refundInFlight: refundRuns(stores.operations, link.id),
    by: "self",
  })
}

export async function markLinkRefunded(
  stores: LinkStores,
  params: PaylinkParams,
  account: string,
  refundTxHash?: string,
  refundKind?: PaylinkRecovery,
): Promise<void> {
  const link = await createdLink(stores, params, account)
  if (!link) return
  await stores.paylinks.apply(link.id, { type: "refunded", refundTxHash, refundKind })
}

export async function saveRefundSubmitted(
  stores: LinkStores,
  operationId: string,
  params: PaylinkParams,
  account: string,
  refundTxHash: string,
  refundKind: PaylinkRecovery,
): Promise<void> {
  const { operations, paylinks } = stores
  await writing(stores, async (w) => {
    if (!(await operations.apply(operationId, { type: "sent", txHash: refundTxHash }, w)))
      throw new WalletError("invariant", "paylink refund: no record for its hash")
    const link = await createdLink(stores, params, account, w)
    if (link)
      await paylinks.apply(link.id, { type: "refundSubmitted", refundTxHash, refundKind }, w)
  })
}

export async function creatorLinkFor(
  stores: LinkStores,
  fragment: string,
): Promise<PaylinkRecord | null> {
  let params
  try {
    params = decodePaylinkInline(fragment)
  } catch {
    return null
  }
  return (await createdLink(stores, params)) ?? null
}

function emitPaylinkStage(
  stage: PaylinkLifecycleEvent["stage"],
  flavor: LinkFlavor,
  deps: ReadyPaylinkDeps,
  secret: { toBuffer(): Uint8Array },
  amount: bigint | undefined,
  decimals: number,
): void {
  void bestEffort(
    "unknown",
    paylinkPh({ rollupAddress: deps.rollupAddress, secret }).then((ph) =>
      deps.session.page.platform.telemetry.paylinkEvent({
        stage,
        flavor,
        amount_bucket: paylinkAmountBucket(amount, decimals),
        paylink_ph: ph,
      }),
    ),
  )
}

export type CreatedLink = PaymentLink & { txHash: string }

export interface CreateLinkOptions {
  expiryDays?: number
  memo?: string
  senderTag?: string
  voucher?: boolean
  onLink?: (link: PaymentLink) => void
}

async function voucherSponsor(deps: ReadyPaylinkDeps): Promise<ClaimSponsorContext | undefined> {
  try {
    return (await deps.session.page.sponsors.rail(deps, RAIL_VOUCHER)).sponsor
  } catch (err) {
    if (err instanceof UnknownRailError) return undefined
    throw new WalletError(
      "paylink.voucherUnread",
      "We couldn't check whether this link still pays for its claim. Please try again.",
      { cause: err },
    )
  }
}

async function linkVoucher(
  deps: ReadyPaylinkDeps,
  params: ReturnType<typeof decodePaylinkInline>,
  timeoutMs = VOUCHER_CHECK_TIMEOUT_MS,
  voucherUses = paylinkVoucherUses,
): Promise<ClaimSponsorContext | undefined> {
  const sponsor = await voucherSponsor(deps)
  if (!sponsor) return undefined
  let uses: number
  try {
    const read = voucherUses(
      { wallet: deps.wallet, contractService: deps.contractService, sponsor },
      params,
    )
    uses = await within(read, "voucher uses", { ms: timeoutMs })
  } catch (err) {
    throw new WalletError(
      "paylink.voucherUnread",
      "We couldn't check whether this link still pays for its claim. Please try again.",
      { cause: err },
    )
  }
  return uses > 0 ? sponsor : undefined
}

export async function voucherAvailable(
  input: PayerDeps & { session: { page: Pick<Page, "sponsors"> } },
  readAllowance = readClaimFpcAllowance,
): Promise<boolean> {
  const read = async () => {
    const deps = await readyPaylinkDeps(input)
    await deps.session.page.sponsors.rail(deps, RAIL_VOUCHER)
    const { sponsor } = await deps.session.page.sponsors.rail(deps, RAIL_REGISTERED)
    const allowance = await readAllowance(
      deps.wallet,
      sponsor.fpcAddress,
      sponsor.fpcArtifact,
      deps.account.getAddress(),
      sponsor.railId,
    )
    return allowanceCovers(deriveAllowanceState(allowance), 2)
  }
  const available = await bestEffort(
    "paylink.voucherUnread",
    (async () => within(read(), "voucher availability", { ms: VOUCHER_CHECK_TIMEOUT_MS }))(),
  )
  return available ?? false
}

export function createSponsoredLink(
  deps: SponsoredPaylinkDeps,
  amountDisplay: string,
  onStage?: (stage: CreateStage) => void,
  opts: CreateLinkOptions = {},
): Promise<CreatedLink> {
  const decimals = tokenDecimalsForNetwork(deps.session.page.config.network)
  const summary = linkSummary(parseEscrowAmount(amountDisplay, decimals).human)
  return runOperation(
    deps.session,
    flowCancelled(deps.session.page.platform),
    { operationId: nextOperationId("paylink-create"), flow: "paylink-create", summary },
    (op) => createSponsoredLinkFlow(op, deps, amountDisplay, onStage, opts),
    (created) => created.txHash,
  )
}

async function createSponsoredLinkFlow(
  op: OperationHandle,
  input: SponsoredPaylinkDeps,
  amountDisplay: string,
  onStage?: (stage: CreateStage) => void,
  opts: CreateLinkOptions = {},
): Promise<CreatedLink> {
  const deps = await readyPaylinkDeps(input)
  const { expiryDays = DEFAULT_CLAIM_WINDOW_DAYS, memo, senderTag, voucher = false } = opts
  onStage?.("building")
  const svc = service(deps)
  const sponsor = await deps.session.page.sponsors.context(deps, RAIL_REGISTERED)
  const voucherRail = voucher
    ? await bestEffort("paylink.voucherUnread", voucherSponsor(deps))
    : undefined
  await redeemPendingDeposits(deps.session, deps)

  const { network } = input.session.page.config
  const { links } = input.session.page.platform
  const decimals = tokenDecimalsForNetwork(network)
  const { atomic: amount } = parseEscrowAmount(amountDisplay, decimals)
  const stores = deps.session
  const masterSecret = await stores.auth.getSecretKey()
  if (!masterSecret) throw new WalletError("account.locked", "no master secret to create a paylink")

  const chainNow = BigInt(await latestChainSeconds(deps.wallet.node))
  const windowSeconds = BigInt(expiryDays) * SECONDS_IN_A_DAY
  const graceSeconds =
    deps.session.page.platform.links.claimGraceSeconds ?? PAYLINK_GRACE_PERIOD_SECONDS
  if (windowSeconds <= graceSeconds) {
    throw new WalletError(
      "invariant",
      `paylink grace period (${graceSeconds}s) must be shorter than the claim window (${windowSeconds}s)`,
    )
  }
  if (windowSeconds < PAYLINK_MIN_CLAIM_WINDOW_SECONDS) {
    throw new WalletError("config.invalid", `claim window ${windowSeconds}s is under a day`)
  }
  const windows = paylinkWindows(chainNow, windowSeconds, graceSeconds)

  const { operationId } = op
  const token = await linkToken(deps, amount)
  const draft: LinkDraft = {
    timestamp: deps.session.page.now(),
    operationId,
    networkId: deps.wallet.networkId.toLowerCase(),
    kind: "paylink-create",
    amountAtomic: amount,
    token,
    tokenAddress: token.address,
    flavor: "direct",
    obsidionAccountAddress: deps.account.getAddress().toString(),
    ...(memo !== undefined ? { memo } : {}),
  }
  const rowFields = (p: { secret: Fr; fallbackSecret: Fr }, link: PaymentLink) => ({
    payToEmailSecret: p.secret.toString(),
    fallbackSecret: p.fallbackSecret.toString(),
    fromClaimable: Number(windows.fromClaimable),
    untilClaimable: Number(windows.untilClaimable),
    refundableUntil: Number(windows.refundableUntil),
    paylink: paylinkRowUrl(links, link.fragment),
  })
  let params: Awaited<ReturnType<PaylinkService["createSponsoredPaylink"]>>
  let link: PaymentLink | undefined
  const submission = trackSubmission(deps.session.page.prover.progress, operationId)
  try {
    onStage?.("proving")
    params = await svc.createSponsoredPaylink(
      {
        amount,
        token: deps.tokenService.tokenAddress,
        window: windows,
        memo,
        senderTag,
        masterSecret,
        ...(voucherRail ? { voucher: { railId: voucherRail.railId } } : {}),
      },
      sponsor,
      {
        operationId,
        onTxHash: saveLinkTxHash(stores, operationId),
        onPrepared: async (prepared) => {
          link = {
            ...linkShape(links, network, encodePaylinkInline(prepared), amount, "direct"),
            memo,
          }
          await savePreparedLink(stores, draft, rowFields(prepared, link))
          opts.onLink?.(link)
        },
      },
    )
    if (sponsor.subscribe) noteSubscribed(deps, sponsor.fpcAddress, sponsor.railId)
    deps.session.oweFpcRefuel({ address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact })
    onStage?.("submitting")
    if (!link)
      throw new WalletError("invariant", "sponsored paylink create never prepared its link")
    link = {
      ...linkShape(links, network, encodePaylinkInline(params), amount, "direct"),
      memo,
    }
    await fundLink(stores, operationId, paylinkRowUrl(links, link.fragment))
  } catch (e) {
    throw await paylinkFailure(stores, operationId, e, submission, deps.wallet.node)
  } finally {
    submission.stop()
  }
  emitPaylinkStage("created", "direct", deps, params.secret, amount, decimals)
  return { ...link, txHash: params.txHash }
}

export async function claimSponsoredLink(
  deps: SponsoredPaylinkDeps,
  fragment: string,
  onStage?: (stage: CreateStage) => void,
  opts?: ClaimSponsoredLinkOptions,
): Promise<string> {
  const release = opts?.fundRegistration
    ? deps.session.page.platform.telemetry.signingFlow("onboarding")
    : undefined
  try {
    return await runOperation(
      deps.session,
      flowCancelled(deps.session.page.platform),
      {
        operationId: nextOperationId("paylink-claim"),
        flow: "paylink-claim",
        summary: linkSummary(null),
      },
      (op) => {
        const { now } = deps.session.page
        const ends = now() + CLAIM_PREPARE_TIMEOUT_MS
        const prepare: Prepare = (step) =>
          within(step, "claim preparation", { ms: ends - now() }).catch((e: unknown) => {
            throw now() >= ends
              ? new WalletError("paylink.claimTimedOut", undefined, { cause: e })
              : e
          })
        return claimSponsoredLinkFlow(op, deps, fragment, prepare, onStage, opts)
      },
      (txHash) => txHash,
      { dropRetryable: opts?.dropRetryable },
    )
  } finally {
    release?.()
  }
}

export interface ClaimSponsoredLinkOptions {
  fundRegistration?: boolean
  dropRetryable?: boolean
  batchRegistrationBroadcast?: boolean
}

type Prepare = <T>(step: Promise<T>) => Promise<T>

async function claimSponsoredLinkFlow(
  op: OperationHandle,
  input: SponsoredPaylinkDeps,
  fragment: string,
  prepare: Prepare,
  onStage?: (stage: CreateStage) => void,
  opts?: ClaimSponsoredLinkOptions,
): Promise<string> {
  onStage?.("building")
  const deps = await readyPaylinkDeps(input)
  const stores = deps.session
  const svc = service(deps)
  const params = decodePaylinkInline(fragment)
  const read = readPaylinkNote(svc, params).then(async (note) => {
    if (!note) return note
    const tuple = deps.session.page.chain.paylinkTuple(note.tokenAddress.toString()).read()
    await within(tuple, "token check", { ms: TOKEN_CHECK_TIMEOUT_MS }).catch((e: unknown) => {
      if (e instanceof WalletError && e.code === "paylink.deploymentUnavailable") throw e
      throw new WalletError("paylink.tokenUnread", undefined, { cause: e })
    })
    return note
  })
  const note = await claimNote(op, deps, params, prepare(read))
  const decimals = tokenDecimalsForNetwork(input.session.page.config.network)
  op.describe(linkSummary(note && formatUnits(note.amount, decimals)))
  const { operationId } = op
  await startPayout(op, deps, "paylink-claim", params, note?.amount)
  const { sponsor, voucherRail } = await prepare(
    claimRail(deps, params, Boolean(opts?.fundRegistration)),
  )
  onStage?.("proving")
  let txHash: string
  let burn: Awaited<ReturnType<typeof seedRegistrationBurn>> | undefined
  let publish: Awaited<ReturnType<typeof registrationPublish>> | undefined
  const submission = trackSubmission(deps.session.page.prover.progress, operationId)
  try {
    const slice = await prepare(
      registrationSlice(deps, note?.amount, Boolean(opts?.fundRegistration)),
    )
    const batched = opts?.batchRegistrationBroadcast ?? CLAIM_BATCHES_REGISTRATION_BROADCAST
    publish = slice?.unpublished
      ? await prepare(registrationPublish(deps, slice.unpublished, batched))
      : undefined
    if (publish && !publish.calls) {
      await publish.alone()
      publish = undefined
    }
    burn = slice ? await seedRegistrationBurn(deps, params, slice, operationId) : undefined
    const send = (broadcasts?: ContractFunctionInteraction[]) =>
      svc.claimSponsoredPaylink(params, sponsor, {
        operationId,
        onTxHash: async (hash, tx) => {
          await writing(stores, async (w) => {
            if (!(await stores.operations.apply(operationId, { type: "sent", txHash: hash }, w)))
              throw new WalletError("invariant", "paylink claim: no record for its hash")
            await burn?.stamp(hash, w, tx)
          })
        },
        ...(voucherRail
          ? {
              voucher: {
                railId: voucherRail.railId,
                ...(slice ? { withdraw: burnArgs(slice) } : {}),
              },
            }
          : slice
          ? { withdraw: burnArgs(slice) }
          : {}),
        ...(broadcasts ? { broadcasts } : {}),
      })
    try {
      try {
        txHash = await send(publish?.calls)
      } catch (err) {
        if (!publish || !(err instanceof ClaimBatchFullError)) throw err
        await publish.alone()
        publish = undefined
        txHash = await send()
      }
    } catch (err) {
      const broadcast = burn ? await burn.recover(err) : null
      if (!broadcast) throw err
      await publish?.inFlight(broadcast)
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
      throw new TxInFlightError(broadcast, err)
    }
    await publish?.landed()
    await burn?.mined(txHash)
    if (sponsor.subscribe) noteSubscribed(deps, sponsor.fpcAddress, sponsor.railId)
    deps.session.oweFpcRefuel({ address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact })
    onStage?.("submitting")
    await bestEffort(
      "unknown",
      markLinkClaimed(stores, params, deps.account.getAddress().toString()),
    )
  } catch (e) {
    if (e instanceof TxInFlightError) throw e
    const failure = await paylinkFailure(stores, operationId, e, submission, deps.wallet.node)
    throw failure === e ? claimWindowFailure(e) : failure
  } finally {
    submission.stop()
  }
  emitPaylinkStage("claimed", "direct", deps, params.secret, note?.amount, decimals)
  return txHash
}

export interface RegistrationSlice {
  l1Recipient: EthAddress
  amount: bigint
  withdrawalFee: bigint
  relayerTip: bigint
  proverTip: bigint
  target: bigint
  returned: bigint
  withdrawal: WithdrawalOptions
  unpublished?: PendingRegistrationRecord
}

function burnArgs({ l1Recipient, amount, proverTip, withdrawal }: RegistrationSlice) {
  return { l1Recipient, amount, proverTip, withdrawal }
}

export async function claimRail(
  deps: ReadyPaylinkDeps,
  params: ReturnType<typeof decodePaylinkInline>,
  fundRegistration: boolean,
  voucherUses = paylinkVoucherUses,
): Promise<{ sponsor: ClaimSponsorContext; voucherRail: ClaimSponsorContext | undefined }> {
  if (fundRegistration) {
    const voucherRail = await linkVoucher(
      deps,
      params,
      REGISTRATION_VOUCHER_CHECK_TIMEOUT_MS,
      voucherUses,
    )
    if (!voucherRail) throw new WalletError("paylink.voucherSpent")
    return { sponsor: voucherRail, voucherRail }
  }
  try {
    return {
      sponsor: await deps.session.page.sponsors.context(deps, RAIL_REGISTERED),
      voucherRail: undefined,
    }
  } catch (err) {
    if (!(err instanceof WalletError && err.code === "registration.pending")) throw err
    const voucherRail = await linkVoucher(deps, params, VOUCHER_CHECK_TIMEOUT_MS, voucherUses)
    if (!voucherRail) throw err
    return { sponsor: voucherRail, voucherRail }
  }
}

export async function registrationSlice(
  deps: ReadyPaylinkDeps,
  noteAmount: bigint | undefined,
  required: boolean,
  nowMs: number = deps.session.page.now(),
): Promise<RegistrationSlice | undefined> {
  if (!required) return undefined
  const record = currentRegistration(
    loadedRegistrations(deps.session.registrations),
    deps.account.getAddress().toString(),
  )
  if (!record || record.phase !== "awaiting_deposit" || record.fundedAt !== undefined) {
    throw new WalletError(
      "registration.fundingRefused",
      "this account has no registration waiting for the link's deposit",
    )
  }
  const terms = record.terms ?? null
  const offer = registrationOffer(terms)
  if (offer.funding !== "paylink") {
    throw new WalletError(
      "registration.fundingRefused",
      "this registration is not one a paylink's ticket bought, so its deposit is asked for, never burned",
    )
  }
  if (offer.blocked) {
    throw new WalletError("registration.fundingBlocked")
  }
  if (quoteExpired(terms, nowMs)) {
    throw new WalletError(
      "registration.fundingExpired",
      "the registration's reservation lapsed; renew it before the link funds it",
    )
  }
  const schedule = signedSchedule(terms)
  if (!schedule) {
    throw new WalletError(
      "registration.fundingRefused",
      "the registration carries no signed schedule to price the burn from",
    )
  }
  if (noteAmount === undefined) {
    throw new WalletError("registration.fundingRefused", "the link's amount is unknown")
  }
  const tuple = await deps.session.page.chain.oxideTuple.read()
  const unpriced = (what: string, err: unknown) =>
    new WalletError("registration.fundingRefused", `the portal's ${what} could not be read`, {
      cause: err,
    })
  const proverTip = committedProverTip(terms)
  let withdrawalFee: bigint
  try {
    withdrawalFee = await withdrawalExecutorFee(deps.session.page.chain, tuple, "stablecoin")
  } catch (err) {
    throw unpriced("withdrawal fee", err)
  }
  const coverage = goldenTicketCoverage(noteAmount, schedule, proverTip, withdrawalFee)
  if (!coverage.covers) {
    throw new WalletError(
      "registration.fundingUncovered",
      `the link holds ${noteAmount} and the registration burns ${coverage.burn}`,
    )
  }
  let withdrawal: WithdrawalOptions
  try {
    withdrawal = payoutOptions(deps.session.page.chain.l1Client(), tuple)
  } catch (err) {
    throw unpriced("withdrawal state", err)
  }
  return {
    l1Recipient: EthAddress.fromString(record.sipaAddress),
    amount: coverage.burn,
    withdrawalFee,
    relayerTip: WITHDRAW_RELAYER_TIP,
    proverTip,
    target: coverage.sipaTarget,
    returned: coverage.returned,
    withdrawal,
    ...(record.broadcast ? {} : { unpublished: record }),
  }
}

async function registrationPublish(
  deps: ReadyPaylinkDeps,
  record: PendingRegistrationRecord,
  batched: boolean,
) {
  const { config } = deps.session.page
  const address = record.sipaAddress.toLowerCase()
  const { sipaDeposits: store, holdBroadcast, registrationPayloads } = deps.session
  await store.ready
  const own = ownBroadcast(deps.session, address, {
    kind: "registration",
    source: { type: "registration", account: record.account },
  })
  try {
    await within(broadcastAttemptEnded(store.view, address), "registration publish", {
      ms: PUBLISH_SETTLE_MS,
    })
  } catch (err) {
    throw new WalletError(
      "registration.publishUnsettled",
      "the registration's deposit address is still being published; claim once it lands",
      { cause: err },
    )
  }
  const landed = async (): Promise<void> => {
    registrationPayloads.delete(address)
    await deps.session.registrations.broadcastSent(address)
    await own.land()
  }
  if (own.job()?.state === "landed") {
    await landed()
    return undefined
  }
  let built: Awaited<ReturnType<typeof registrationBroadcastPayload>>
  try {
    built = await registrationBroadcastPayload(
      deps.wallet,
      deps.session.registrationFront,
      record,
      deps.session,
    )
  } catch (err) {
    throw new WalletError(
      "registration.fundingUnpublished",
      "the registration's deposit address cannot be published yet",
      { cause: err },
    )
  }
  if ("deferred" in built)
    throw new WalletError(
      "registration.fundingUnpublished",
      "the registration's deposit address cannot be published yet: its broadcast was deferred",
    )
  const sender = {
    wallet: deps.wallet,
    account: built.account,
    contractService: deps.contractService,
    config,
    handle: record.tag,
    session: deps.session,
  }
  await cacheFreshClaim(sender, built.payload)
  const calls = batched
    ? (await registrationBroadcastCalls(sender, built.payload)).calls
    : undefined
  await own.replace()
  return {
    calls,
    async alone(): Promise<void> {
      let noted: Promise<unknown> | undefined
      const release = holdBroadcast(address)
      try {
        await createRegistrationBroadcaster(sender)(built.payload, {
          onTxHash: async (txHash) => {
            noted = own.owe(txHash)
            await noted
          },
        })
      } catch (err) {
        release()
        if (!noted) throw err
        await noted
        await bestEffort(
          "unknown",
          within(broadcastAttemptEnded(store.view, address), "registration publish", {
            ms: PUBLISH_SETTLE_MS,
          }),
        )
        if (own.job()?.state !== "landed") throw err
      }
      try {
        await landed()
      } finally {
        release()
      }
    },
    landed,
    async inFlight(txHash: string): Promise<void> {
      await own.owe(txHash)
    },
  }
}

async function seedRegistrationBurn(
  deps: ReadyPaylinkDeps,
  params: ReturnType<typeof decodePaylinkInline>,
  slice: RegistrationSlice,
  operationId: string,
) {
  const store = deps.session.withdrawals
  await store.ready
  const token = await deps.tokenService.fetchTokenInformation()
  const tuple = await deps.session.page.chain.oxideTuple.read()
  const localId = newWithdrawalLocalId(deps.session.page.now())
  const startTime = deps.session.page.now()
  await store.create({
    localId,
    operationId,
    networkId: deps.wallet.networkId,
    recipient: getAddress(slice.l1Recipient.toString()),
    recipientProvenance: "saved-recipient",
    source: "paylink",
    intent: "registration",
    paylinkId: paylinkIdentity(params),
    amount: formatUnits(slice.amount, token.decimals),
    rawAmount: slice.amount.toString(),
    ...(slice.returned > 0n ? { returned: slice.returned.toString() } : {}),
    relayerTip: slice.relayerTip.toString(),
    ...(slice.withdrawalFee ? { withdrawalFee: slice.withdrawalFee.toString() } : {}),
    ...(slice.proverTip ? { proverTip: slice.proverTip.toString() } : {}),
    tokenSymbol: token.symbol,
    tokenDecimals: token.decimals,
    phase: "submitting",
    startTime,
    deployment: await currentDeployment(tuple, "stablecoin"),
  })
  const submission = trackWithdrawalSubmission(
    deps.session.page.prover.progress,
    store,
    localId,
    operationId,
  )
  return {
    stamp: (hash: string, w?: Write, tx?: BurnTx) => submission.stampIn(hash, w, tx),
    async recover(err: unknown): Promise<string | null> {
      try {
        const pending = await submission.recover(deps.wallet.node, deps.session.page.now())
        const broadcast = pending && (pending.l2TxHash ?? submission.txHash)
        if (pending && broadcast) {
          void deps.session.wake(deps.session.withdrawalTracker)
          return broadcast
        }
        if (flowCancelled(deps.session.page.platform)(err)) {
          await bestEffort("unknown", store.remove(localId))
        } else {
          const failed = { phase: "failed", failure: withdrawalFailure(err) } as const
          await bestEffort("unknown", store.apply(localId, { type: "patch", fields: failed }))
        }
        return null
      } finally {
        submission.stop()
      }
    },
    async mined(txHash: string): Promise<void> {
      const durationMs = deps.session.page.now() - startTime
      submission.stop()
      await bestEffort(
        "storage.unavailable",
        (async () => {
          const receipt = await bestEffort(
            "unknown",
            deps.wallet.node.getTxReceipt(TxHash.fromString(txHash)),
          )
          if (receipt?.blockNumber !== undefined) {
            await store.apply(localId, {
              type: "mined",
              l2TxHash: txHash,
              blockNumber: receipt.blockNumber,
              rawAmount: slice.amount.toString(),
              relayerTip: slice.relayerTip.toString(),
            })
            void recordBurnDuration(deps.session.burnDurations, durationMs)
          } else {
            await store.apply(localId, {
              type: "patch",
              fields: { phase: "submitting", l2TxHash: txHash as Hex },
            })
          }
          void deps.session.wake(deps.session.withdrawalTracker)
        })(),
      )
    },
  }
}

export function claimLinkToL1(
  deps: SponsoredPaylinkDeps,
  fragment: string,
  recipient: Address,
  screener: AddressScreener,
  onStage: (stage: WithdrawStage) => void,
  recipientAlias?: string,
  receiveAsset: WithdrawalReceiveAsset = "DAI",
  quote?: SwapCommit,
  proverTip = 0n,
  bridge?: BridgeOutChoice,
): Promise<WithdrawalRecord> {
  const summary = `Paylink to ${recipientAlias?.trim() || "Ethereum"}`
  return runLinkBurn(
    deps.session,
    flowCancelled(deps.session.page.platform),
    fragment,
    summary,
    (op) =>
      claimLinkToL1Flow(
        op,
        deps,
        fragment,
        recipient,
        screener,
        onStage,
        recipientAlias,
        receiveAsset,
        quote,
        proverTip,
        bridge,
      ),
  )
}

async function planLinkClaimSwap(
  session: ChainSession & Pick<PaylinkSession, "auth" | "page">,
  fragment: string,
  amount: bigint,
  recipient: Address,
  receiveAsset: WithdrawalReceiveAsset,
  quote?: SwapCommit,
  proverTip = 0n,
): Promise<PlannedLeg | undefined> {
  const chain = await chainOf(session)
  const { note, tuple } = await readPaylinkSource(chain, fragment, session.page)
  if (note.amount !== amount) throw new WalletError("paylink.balanceChanged")
  return planPayoutLeg(
    session.page.chain,
    (tuple) => sessionSwapRecoverer(session, tuple),
    receiveAsset,
    recipient,
    amount,
    quote,
    tuple,
    proverTip,
  )
}

async function claimLinkToL1Flow(
  op: OperationHandle,
  input: SponsoredPaylinkDeps,
  fragment: string,
  recipient: Address,
  screener: AddressScreener,
  onStage: (stage: WithdrawStage) => void,
  recipientAlias?: string,
  receiveAsset: WithdrawalReceiveAsset = "DAI",
  quote?: SwapCommit,
  proverTip = 0n,
  bridge?: BridgeOutChoice,
): Promise<WithdrawalRecord> {
  const startedAt = input.session.page.now()
  onStage("building")
  const { config, chain } = input.session.page
  const liveDeps = await readyPaylinkDeps(input)
  const { params, note, tuple } = await readPaylinkSource(liveDeps, fragment, input.session.page)
  const { wallet, account } = liveDeps
  const sourceContext = await historicTokenContext(chain, wallet, account, tuple)
  const deps = { ...liveDeps, ...sourceContext }
  const svc = service(deps)
  const amount = note.amount
  const decimals = tokenDecimalsForNetwork(config.network)
  assertWithinWithdrawalLimit(
    amount,
    await chain.txAmountCap(tuple.portal as Address).read(),
    "link",
    decimals,
  )
  const verdict = await screener.screen(recipient, bridge?.chain.chainId)
  if (!verdict.compliant) {
    const reason = verdict.reason?.message
    throw reason
      ? new WalletError("withdraw.addressRefused", reason, { data: { reason } })
      : new WalletError("withdraw.addressBlocked")
  }
  const sponsor = await deps.session.page.sponsors.context(deps, RAIL_REGISTERED, { tuple })
  const bridgeLeg =
    bridge &&
    (await planBridgeLeg(input.session.page, tuple, {
      ...bridge,
      from: deps.account.getAddress(),
      amount,
      recipient,
      proverTip,
      recoverer: await sessionSwapRecoverer(deps.session, tuple),
    }))
  const {
    stablecoin,
    options,
    record: legRecord,
  } = splitLeg(
    bridgeLeg
      ? undefined
      : await planLinkClaimSwap(
          deps.session,
          fragment,
          amount,
          recipient,
          receiveAsset,
          quote,
          proverTip,
        ),
  )
  const routed = bridgeLeg ?? (options && { options, record: legRecord ?? {} })
  const payout = burnPayout({ ...routed?.options })
  const { withdrawalFee, relayerTip } = burnCharges(
    routed,
    await withdrawalExecutorFee(input.session.page.chain, tuple, payout),
  )
  const fee = withdrawalFee + relayerTip + proverTip
  if (amount <= fee) throw new WalletError("paylink.belowWithdrawalFee", `${amount} <= ${fee}`)
  const withdrawal = routed
    ? { ...withdrawalOptions(chain.l1Client(), tuple), ...routed.options }
    : payoutOptions(chain.l1Client(), tuple, stablecoin)
  const token = await deps.tokenService.fetchTokenInformation()
  op.describe(`$${formatUnits(amount - fee, decimals)} to ${recipientAlias?.trim() || "Ethereum"}`)
  const paylinkId = paylinkIdentity(params)
  await owePaylinkClaim(deps.session.page, deps.session.owedClaims, paylinkId, {
    rollupAddress: deps.rollupAddress,
    secret: params.secret,
    flavor: "direct",
    amount,
    decimals,
  })
  const { record, result } = await runBurn({
    op,
    session: deps.session,
    record: {
      recipient,
      recipientProvenance: "saved-recipient",
      recipientAlias: recipientAlias?.trim() || undefined,
      source: "paylink",
      paylinkId,
      amount: formatUnits(amount - fee, token.decimals),
      rawAmount: amount.toString(),
      relayerTip: relayerTip.toString(),
      ...(withdrawalFee ? { withdrawalFee: withdrawalFee.toString() } : {}),
      ...(proverTip ? { proverTip: proverTip.toString() } : {}),
      tokenSymbol: token.symbol,
      tokenDecimals: token.decimals,
      phase: "submitting",
      startTime: deps.session.page.now(),
      deployment: await currentDeployment(tuple, payout),
      ...(routed ? routed.record : stablecoinRecordFields(stablecoin)),
    },
    burn: (seeded, onTxHash) => {
      onStage("proving")
      return svc.claimSponsoredPaylinkToL1(
        params,
        EthAddress.fromString(withdrawalRecipients(seeded).release),
        { proverTip, withdrawal },
        sponsor,
        { operationId: op.operationId, onTxHash },
      )
    },
    minedFigures: async () => ({
      amount: amount.toString(),
      relayerTip: relayerTip.toString(),
    }),
  }).catch((e: unknown) => {
    throw claimWindowFailure(e)
  })
  void bestEffort(
    "unknown",
    deps.session.withdrawals
      .all()
      .then((burns) => reportPaylinkClaims(deps.session.page, burns, deps.session.owedClaims)),
  )
  if (!result) return record
  void recordBurnDuration(deps.session.burnDurations, deps.session.page.now() - startedAt)
  onStage("submitting")
  let mined = record
  await bestEffort(
    "storage.unavailable",
    (async () => {
      if (mined.rawAmount !== amount.toString()) {
        const net = { phase: mined.phase, amount: withdrawalAmounts(mined).netDisplay }
        mined =
          (await deps.session.withdrawals.apply(mined.localId, { type: "patch", fields: net })) ??
          mined
      }
      if (sponsor.subscribe) noteSubscribed(deps, sponsor.fpcAddress, sponsor.railId)
      deps.session.oweFpcRefuel({ address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact })
      await markLinkClaimed(deps.session, params, deps.account.getAddress().toString())
      if (deps.session.contacts)
        void upsertSavedL1WalletContact(deps.session.contacts, {
          address: recipient,
          name: recipientAlias,
        })
    })(),
  )
  return mined
}

export async function recoverSponsoredLink(
  input: SponsoredPaylinkDeps,
  fragment: string,
  onStage?: (stage: CreateStage) => void,
  onTxHash?: TxHashCallback,
  covered?: CoveredRefund,
  run?: RefundRun,
): Promise<string> {
  const params = decodePaylinkInline(fragment)
  const deps = await readyPaylinkDeps(input)
  const cancelled = flowCancelled(deps.session.page.platform)
  const operation = {
    operationId: run?.operationId ?? nextOperationId("paylink-refund"),
    flow: "paylink-reclaim",
    summary: linkSummary(null),
    ...(await payout(deps, "paylink-refund", params, undefined)),
  } as const
  const flow = async (op: OperationHandle) => {
    await run?.begun()
    const txHash = await recoverSponsoredLinkFlow(
      op,
      deps,
      fragment,
      params,
      onStage,
      onTxHash,
      covered,
    )
    if (run) op.leaveToChain(txHash)
    return txHash
  }
  return run?.background
    ? runBackgroundOperation(deps.session, cancelled, operation, flow)
    : runOperation(deps.session, cancelled, operation, flow, (txHash) => txHash)
}

export interface RefundRun {
  operationId: string
  background: boolean
  begun(): Promise<void>
}

export interface CoveredRefund {
  authwitNonce: Fr
  preauthorized: PreauthorizedIntents
}

export async function recoverLinkIntent(
  input: SponsoredPaylinkDeps,
  fragment: string,
  fpc: AztecAddress,
  authwitNonce: Fr,
): Promise<Fr> {
  return service(await readyPaylinkDeps(input)).sponsoredRefundIntent(
    decodePaylinkInline(fragment),
    { fpcAddress: fpc },
    authwitNonce,
  )
}

export async function linkRefundable(
  deps: ViewLinkDeps & { session: { page: CheckpointedTipPage } },
  row: Pick<PaylinkRecord, "untilClaimable" | "refundableUntil"> | null,
  fragment: string,
  status: Pick<PaylinkService, "paylinkClaimBlock"> = statusService(deps),
): Promise<"now" | "later" | "spending" | "spent"> {
  const spentAt = await status.paylinkClaimBlock(decodePaylinkInline(fragment))
  if (spentAt !== undefined)
    return spentAt <= (await deps.session.page.checkpointedTip.read()) ? "spent" : "spending"
  const now = await latestChainSeconds(deps.wallet.node)
  if (row?.untilClaimable != null && now > row.untilClaimable) return "now"
  return row?.refundableUntil != null && canCancelAt(row.refundableUntil, now) ? "now" : "later"
}

export const HISTORIC_READS = {
  findHistoricTuple: ((...a) => findHistoricTuple(...a)) as typeof findHistoricTuple,
  historicTokenContext: ((...a) => historicTokenContext(...a)) as typeof historicTokenContext,
}

export async function refundDepsForRow(
  deps: ReadyPaylinkDeps,
  row: Pick<PaylinkRecord, "tokenAddress"> | null,
  reads = HISTORIC_READS,
): Promise<{ deps: ReadyPaylinkDeps; tuple?: OxideEnvTuple }> {
  const tokenAddress = row?.tokenAddress
  const current = deps.tokenService.tokenAddressOrNull?.toString()
  if (!tokenAddress || !current || tokenAddress.toLowerCase() === current.toLowerCase()) {
    return { deps }
  }
  const { config, chain } = deps.session.page
  const historic = await reads.findHistoricTuple(config, tokenAddress)
  if (!historic) {
    throw new WalletError(
      "paylink.refundTokenUnavailable",
      `The refund token ${tokenAddress} has no available deployment`,
    )
  }
  const context = await reads.historicTokenContext(chain, deps.wallet, deps.account, historic)
  return { deps: { ...deps, ...context }, tuple: historic }
}

async function recoverSponsoredLinkFlow(
  op: OperationHandle,
  liveDeps: ReadyPaylinkDeps,
  fragment: string,
  params: PaylinkParams,
  onStage?: (stage: CreateStage) => void,
  onTxHash?: TxHashCallback,
  covered?: CoveredRefund,
): Promise<string> {
  onStage?.("building")
  const flavor: LinkFlavor =
    params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct"
  const stores = liveDeps.session
  const row = await creatorLinkFor(stores, fragment)
  const now = await latestChainSeconds(liveDeps.wallet.node)
  if (row && !linkMadeBy(row, liveDeps.account.getAddress().toString())) {
    throw new WalletError("paylink.notCreator")
  }
  const { deps, tuple } = await refundDepsForRow(liveDeps, row)
  const svc = service(deps)
  const sponsor = await deps.session.page.sponsors.context(deps, RAIL_REGISTERED, { tuple })
  const expired = row?.untilClaimable != null && now > row.untilClaimable
  const refundKind: PaylinkRecovery = expired ? "reclaim" : "cancel"
  if (!expired && row?.refundableUntil != null && !canCancelAt(row.refundableUntil, now)) {
    throw new WalletError("paylink.windowClosed", "paylink window closed")
  }
  const decimals = tokenDecimalsForNetwork(liveDeps.session.page.config.network)
  const rowAmount = row?.token ? formatUnits(row.amountAtomic, row.token.decimals) : undefined
  op.describe(linkSummary(rowAmount))
  const { operationId } = op
  await startPayout(
    op,
    deps,
    "paylink-refund",
    params,
    row && rowAmount !== undefined ? row.amountAtomic : undefined,
  )
  onStage?.("proving")
  const account = deps.account.getAddress().toString()
  const submission = trackSubmission(liveDeps.session.page.prover.progress, operationId)
  let txHash: string
  try {
    txHash = await svc.refundSponsoredPaylink(params, sponsor, {
      operationId,
      ...covered,
      onTxHash: async (hash, tx) => {
        await saveRefundSubmitted(stores, operationId, params, account, hash, refundKind)
        await onTxHash?.(hash, tx)
      },
    })
    if (sponsor.subscribe) noteSubscribed(deps, sponsor.fpcAddress, sponsor.railId)
    deps.session.oweFpcRefuel({ address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact })
    onStage?.("submitting")
    await bestEffort("unknown", markLinkRefunded(stores, params, account, txHash, refundKind))
  } catch (e) {
    const failure = await paylinkFailure(stores, operationId, e, submission, deps.wallet.node)
    const refused =
      failure === e &&
      (isPaylinkAlreadySpentRevert(e)
        ? "paylink.alreadySpent"
        : isPaylinkWindowRevert(e) && "paylink.windowClosed")
    throw refused ? new WalletError(refused, undefined, { cause: e }) : failure
  } finally {
    submission.stop()
  }
  emitPaylinkStage(
    "refunded",
    flavor,
    deps,
    params.secret,
    rowAmount == null ? undefined : parseUnits(String(rowAmount), decimals),
    decimals,
  )
  return txHash
}

function linkShape(
  links: LinkOrigins,
  network: Network,
  fragment: string,
  amount: bigint | undefined,
  flavor: LinkFlavor,
  txHash?: string,
): PaymentLink {
  return {
    url: paylinkShareUrl(links, fragment, network),
    fragment,
    amount:
      amount === undefined ? undefined : formatUnits(amount, tokenDecimalsForNetwork(network)),
    status: "unclaimed",
    flavor,
    txHash,
  }
}

export function decodeLink(page: LinkPage, fragment: string): PaymentLink {
  const params = decodePaylinkInline(fragment)
  const flavor: LinkFlavor =
    params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct"
  if (flavor === "email") throw new WalletError("paylink.emailUnsupported")
  const link = linkShape(page.platform.links, page.config.network, fragment, undefined, flavor)
  return isRetiredLink(params, page.config) ? { ...link, status: "retired" } : link
}

function isRetiredLink(
  params: { chainId: number; rollupVersion: number },
  config: { l1ChainId: number; profileRollupVersion: string },
): boolean {
  return (
    params.chainId === config.l1ChainId &&
    String(params.rollupVersion) !== config.profileRollupVersion
  )
}

export function emitLinkOpened(
  telemetry: Pick<PlatformTelemetry, "paylinkEvent">,
  rollupAddress: string,
  fragment: string,
): void {
  bestEffortSync(
    "unknown",
    () => {
      const params = decodePaylinkInline(fragment)
      const flavor: LinkFlavor =
        params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct"
      void bestEffort(
        "unknown",
        paylinkPh({ rollupAddress, secret: params.secret }).then((ph) =>
          telemetry.paylinkEvent({
            stage: "link_opened",
            flavor,
            amount_bucket: "unknown",
            paylink_ph: ph,
          }),
        ),
      )
    },
    undefined,
  )
}

function statusService(deps: ViewLinkDeps): PaylinkService {
  const sender =
    deps.account ?? ({ getAddress: () => AztecAddress.ZERO } as unknown as ObsidionAccount)
  return new PaylinkService(deps.wallet, sender, {} as TokenService, deps.contractService)
}

async function verifiedSenderTag(
  page: { chain: Pick<PageChainCore, "resolveTag"> },
  tag?: string,
  from?: string,
): Promise<string | undefined> {
  if (!tag || !from) return undefined
  const resolution = await bestEffort(
    "contact.unavailable",
    (async () =>
      within(page.chain.resolveTag(tag, { fresh: false, signIn: false }), "sender tag check", {
        ms: SENDER_TAG_CHECK_TIMEOUT_MS,
      }))(),
  )
  return resolution?.status === "resolved" &&
    resolution.l2Address.toLowerCase() === from.toLowerCase()
    ? tag
    : undefined
}

export function linkClaimed(deps: ViewLinkDeps, fragment: string): Promise<boolean> {
  return statusService(deps).isPaylinkClaimed(decodePaylinkInline(fragment))
}

export async function viewLink(
  deps: ViewLinkDeps,
  fragment: string,
  signal?: AbortSignal,
): Promise<PaymentLink> {
  const params = decodePaylinkInline(fragment)
  const link = decodeLink(deps.session.page, fragment)
  if (link.status === "retired") return link
  const svc = statusService(deps)
  const claimed = await svc.isPaylinkClaimed(params)
  if (claimed) return { ...link, status: "claimed" }
  const read = await bestEffort(
    "paylink.statusUnread",
    (async (): Promise<{ link: PaymentLink }> => {
      const { page } = deps.session
      const resolved = await within(
        svc.resolveLink(params, deps.account).then(async (found) => {
          await page.chain.paylinkTuple(found.note.tokenAddress.toString()).read(signal)
          return found
        }),
        "note read",
        { ms: NOTE_READ_TIMEOUT_MS, signal },
      )
      const decimals = tokenDecimalsForNetwork(page.config.network)
      const senderTag = await verifiedSenderTag(page, resolved.senderTag, resolved.from)
      return {
        link: {
          ...link,
          status: "unclaimed",
          amount: formatUnits(resolved.note.amount, decimals),
          baseUnits: resolved.note.amount,
          tokenAddress: resolved.note.tokenAddress.toString(),
          claimableFrom: resolved.note.claimableFrom,
          claimableUntil: resolved.note.claimableUntil,
          memo: resolved.memo,
          senderTag,
          txHash: resolved.txHash,
        },
      }
    })().catch((e: unknown) => {
      if (!(e instanceof WalletError)) throw e
      if (e.code === "paylink.termsMismatch") return { refused: e }
      if (e.code === "paylink.deploymentUnavailable")
        return { link: { ...link, status: "unrecognized" as const } }
      throw e
    }),
  )
  if (read && "refused" in read) throw read.refused
  return read?.link ?? { ...link, status: "unclaimed" }
}
