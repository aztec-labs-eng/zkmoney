/**
 * Web glue for direct and email-locked ClaimFPC-sponsored paylinks.
 * The sponsored create/claim/view orchestration lives in the
 * shared `PaylinkService` (converged with mobile); this module only supplies
 * the web-specific inputs: the ClaimFPC sponsor context (via
 * `claimSponsorContext`), the localStorage-parked
 * funding-deposit redemption, and the amount/link formatting. Screens build
 * `PaylinkService` from the shared front-core contexts and call these helpers.
 */
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { formatUnits, parseUnits, type Address } from "viem"
import type { PaylinkL1Proof, PaylinkParams } from "@obsidion/sdk"
import { paylinkIdentity, SEND_SUBMIT_TIMEOUT_MS } from "@obsidion/front-core"
import { trackPaylinkSubmission } from "@obsidion/front-core"
import {
  PaylinkService,
  ContractService,
  encodePaylinkInline,
  decodePaylinkInline,
  currentOperation,
  nextOperationId,
  PaylinkActionEnum,
  claimFpcSubscriptionUses,
  hasClaimFpcSubscription,
  type ObsidionAccount,
  type ObsidionWallet,
  type TeeSigner,
  type TokenService,
} from "@obsidion/sdk"
import {
  DEFAULT_CONTRACTS,
  PAYLINK_GRACE_PERIOD_SECONDS,
  SECONDS_IN_A_DAY,
  tokenDecimalsForNetwork,
  ZKJWT_VKEY_HASH,
  WITHDRAW_PROCESSOR_TIP,
} from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  isSubmittedUnconfirmed,
  parseEscrowAmount,
  PaylinkWindowClosedError,
  TransactionStorage,
  TxLifecycleService,
  type PaylinkTransaction,
  type TrackedRow,
  newWithdrawalLocalId,
  upsertSavedL1WalletContact,
  type AddressScreener,
  type WithdrawalRecord,
  readPaylinkNote,
  readPaylinkMemo,
  paylinkWindows,
  withdrawalAmounts,
  withdrawalRecipients,
} from "@obsidion/front-core"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { withTimeout } from "../../lib/withTimeout"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { amountBucket, firePaylinkEvent, paylinkPh, type PaylinkEvent } from "../../lib/analytics"
import { getConfig } from "../../config/env"
import { maybeRefuelFpc } from "../fees/fpcRefuel"
import { findHistoricTuple, historicTokenContext } from "../migration/historicTokenContext"
import {
  claimSponsorContext,
  claimSponsorRail,
  noteSubscribed,
} from "../onboarding/claimSponsorship"
import { latestChainSeconds } from "./chainTime"
import { canCancelAt } from "./claimWindow"
import { RAIL_REGISTERED, RAIL_VOUCHER } from "../onboarding/rails"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import { currentFpcFundingCut } from "../fees/fpcFundingCut"
import { runTrackedFlow, runUserFlow } from "../provingGate"
import type { WithdrawalReceiveAsset } from "../withdraw/withdrawAssets"
import {
  currentDeployment,
  ensureWithdrawalTracker,
  getWithdrawalStore,
  planSwapLeg,
  publishedBurn,
  swapRecordFields,
  type SwapCommit,
  type SwapLeg,
  type WithdrawStage,
} from "../withdraw/withdrawGateway"
import type { CreateStage, LinkFlavor, PaymentLink } from "./types"

/** How long a fresh link stays claimable when the creator picks no expiry. */
export const DEFAULT_CLAIM_WINDOW_DAYS = 30
/** E2e-only: shortens EMAIL links' claim window so the post-expiry reclaim is testable
 * without waiting out the real window. Production builds leave it unset. */
const EMAIL_CLAIM_WINDOW_OVERRIDE = import.meta.env.VITE_E2E_EMAIL_CLAIM_WINDOW_SECONDS as
  | string
  | undefined
/** E2e-only: opens a `from_claimable` grace window (seconds after chain now). Unset = {@link PAYLINK_GRACE_PERIOD_SECONDS}. */
const GRACE_PERIOD_OVERRIDE = import.meta.env.VITE_E2E_PAYLINK_GRACE_SECONDS as string | undefined
const PENDING_DEPOSITS_KEY = "webwallet.pendingDeposits"
/** Cap on `viewLink`'s escrow-note read; see the call site. */
const NOTE_READ_TIMEOUT_MS = 20_000
/** Cap on the allowance reads behind `voucherAvailable`; a stalled read must not pin the review sheet. */
const VOUCHER_CHECK_TIMEOUT_MS = 8_000

export interface SponsoredPaylinkDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  tokenService: TokenService
  contractService: ContractService
  teeSigner: TeeSigner
  /** Active network's rollup address (hydrated by AztecContext at boot) — a `paylinkPh` input. */
  rollupAddress: string
}

/** Wallet + contract service are enough for the nullifier status read (no passkey). */
export interface ViewLinkDeps {
  wallet: ObsidionWallet
  contractService: ContractService
  /** When present, `sync_note` simulates from this account instead of the placeholder. */
  account?: ObsidionAccount
  tokenService?: TokenService
}

interface PendingDeposit {
  leafIndex: string
  amount: string
  recipient: string
  messageSecret: string
}

function service(deps: SponsoredPaylinkDeps): PaylinkService {
  return new PaylinkService(
    deps.wallet,
    deps.account,
    deps.tokenService,
    deps.contractService,
    undefined,
    deps.teeSigner,
  )
}

/** Parked funding deposits, or [] when the key is absent or unparseable. */
function readPendingDeposits(): PendingDeposit[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(PENDING_DEPOSITS_KEY) ?? "[]")
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/**
 * Whether spendable funds exist that the displayed balance cannot see. `createSponsoredLink`
 * redeems parked deposits itself and the escrow claims them in the same tx, so an account funded
 * this way creates links fine while `assets` still reads zero — the overspend gate has to stand
 * down rather than block a create that would have worked.
 */
export function hasPendingDeposits(): boolean {
  return readPendingDeposits().length > 0
}

/**
 * Redeem funding deposits parked in localStorage by `pnpm sandbox:fund-oxide`
 * (STORE PARAMS): `store_deposit` is a free utility sim in this PXE;
 * the create tx then claims the deposit lazily.
 */
async function redeemPendingDeposits(deps: SponsoredPaylinkDeps): Promise<void> {
  const pending = readPendingDeposits()
  if (pending.length === 0) return
  const token = await deps.tokenService.getTokenContract()
  const user = deps.account.getAddress()
  const remaining: PendingDeposit[] = []
  for (const dep of pending) {
    try {
      await token.methods.store_deposit!(
        new Fr(BigInt(dep.leafIndex)),
        BigInt(dep.amount),
        AztecAddress.fromStringUnsafe(dep.recipient),
        Fr.fromHexString(dep.messageSecret),
      ).simulate({ from: user })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (!/already|dedup/i.test(msg)) remaining.push(dep)
    }
  }
  localStorage.setItem(PENDING_DEPOSITS_KEY, JSON.stringify(remaining))
}

/**
 * The pending activity row a sponsored flow writes before signing. Rows ride the same
 * TxLifecycleService → TransactionStorage path as mobile; no lifecycle poller runs on web, so the
 * runner completes the row as soon as the sponsored call resolves.
 */
async function paylinkRow(
  deps: SponsoredPaylinkDeps,
  kind: "paylink-create" | "paylink-claim" | "paylink-refund",
  action: PaylinkActionEnum.PAY | PaylinkActionEnum.CLAIM | PaylinkActionEnum.CLAIM_BACK,
  amountHuman: number | undefined,
  opts?: { flavor?: LinkFlavor; to?: string; memo?: string; claimedPaylinkId?: string },
): Promise<TrackedRow> {
  TransactionStorage.get(webStorage)
  const token = await deps.tokenService.fetchTokenInformation()
  return {
    kind,
    row: {
      action,
      flavor: opts?.flavor ?? "direct",
      ...(opts?.to !== undefined ? { to: opts.to } : {}),
      ...(opts?.memo !== undefined ? { memo: opts.memo } : {}),
      ...(opts?.claimedPaylinkId !== undefined ? { claimedPaylinkId: opts.claimedPaylinkId } : {}),
      token: {
        symbol: token.symbol,
        name: token.name,
        address: token.address,
        logo: "",
        amount: amountHuman ?? 0,
        decimals: token.decimals,
        // Single USD-pegged asset; the activity feed multiplies amount × price.
        price: 1,
        hasUnknownAmount: amountHuman === undefined,
      },
      obsidionAccountAddress: deps.account.getAddress().toString(),
      tokenAddress: token.address,
    },
  }
}

/**
 * Predicate for THIS link's create row. Match secret and flavor: flavor is part of the row
 * identity, and of the key hash, so same-day direct and email links never share a secret.
 */
function createRowMatcher(secret: string, flavor: LinkFlavor, account?: string) {
  return (tx: unknown): boolean => {
    const ptx = tx as Partial<PaylinkTransaction> & { flavor?: LinkFlavor }
    return (
      ptx.emailPaymentAction === PaylinkActionEnum.PAY &&
      ptx.payToEmailSecret === secret &&
      ptx.flavor === flavor &&
      (account === undefined || ptx.obsidionAccountAddress === account)
    )
  }
}

/** When this account created the link, flip its PAY row to claimed (mobile's markTransactionAsClaimed). */
export async function markCreateRowClaimed(
  secret: string,
  flavor: LinkFlavor,
  account: string,
): Promise<void> {
  try {
    await TransactionStorage.get(webStorage).updateTransaction(
      createRowMatcher(secret, flavor, account),
      (tx) => {
        const ptx = tx as PaylinkTransaction
        ptx.isClaimed = true
        ptx.paylink = undefined
      },
    )
  } catch (e) {
    console.warn("marking own paylink row claimed failed:", e)
  }
}

/**
 * Flip the creator's PAY row to refunded (mobile's markTransactionAsRefunded), stamping the refund
 * transaction on it — that row is the only record of the round trip, so it carries both hashes.
 */
export async function markCreateRowRefunded(
  secret: string,
  flavor: LinkFlavor,
  account: string,
  refundTxHash?: string,
): Promise<void> {
  try {
    await TransactionStorage.get(webStorage).updateTransaction(
      createRowMatcher(secret, flavor, account),
      (tx) => {
        const ptx = tx as PaylinkTransaction
        ptx.isRefunded = true
        ptx.paylink = undefined
        if (refundTxHash) ptx.refundTxHash = refundTxHash
      },
    )
  } catch (e) {
    console.warn("marking own paylink row refunded failed:", e)
  }
}

/**
 * This device's create row for a link, keyed by the fragment's secret + flavor — presence marks
 * the viewer as the creator; the full row feeds front-core's `paylinkRefundEligibility`.
 */
export async function creatorRowFor(fragment: string): Promise<PaylinkTransaction | null> {
  try {
    const params = decodePaylinkInline(fragment)
    const flavor: LinkFlavor =
      params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct"
    const rows = await TransactionStorage.get(webStorage).getTransactions()
    const row = rows.find(createRowMatcher(params.secret.toString(), flavor)) as
      | PaylinkTransaction
      | undefined
    return row ?? null
  } catch {
    return null
  }
}

/**
 * Funnel event for a settled lifecycle stage. Never awaited and never throws: the payment has
 * already succeeded by the time this runs, so nothing here may fail it.
 */
function emitPaylinkStage(
  stage: PaylinkEvent["stage"],
  flavor: LinkFlavor,
  deps: SponsoredPaylinkDeps,
  secret: { toBuffer(): Uint8Array },
  amount: bigint | undefined,
  decimals: number,
): void {
  void paylinkPh({ rollupAddress: deps.rollupAddress, secret })
    .then((ph) =>
      firePaylinkEvent({
        stage,
        flavor,
        amount_bucket: amount === undefined ? "unknown" : amountBucket(amount, decimals),
        paylink_ph: ph,
      }),
    )
    .catch(() => {})
}

export type CreatedLink = PaymentLink & { txHash: string }

export interface CreateLinkOptions {
  email?: string
  expiryDays?: number
  memo?: string
  voucher?: boolean
  /**
   * The share link, as soon as it exists — before the passkey prompt, while the deposit has yet to
   * prove. It opens the same escrow as the landed link, which additionally names the funding tx
   * (the claim side reads the memo off that tx).
   */
  onLink?: (link: PaymentLink) => void
  /** The screen's id for this create, so its cancel controls reach it. */
  operationId?: string
}

/** The voucher rail's sponsor context, or undefined where this deployment offers no such rail. */
async function voucherSponsor(deps: SponsoredPaylinkDeps) {
  try {
    return (await claimSponsorRail(deps, RAIL_VOUCHER)).sponsor
  } catch {
    return undefined
  }
}

/**
 * Whether a link created now can carry a voucher: the deployment offers the voucher rail and
 * the creator's allowance covers both the create and the gift it pops. A creator not yet subscribed
 * on the open rail subscribes in the create batch and holds the whole allowance. Never throws — a
 * link without a voucher is still a link.
 */
export async function voucherAvailable(deps: SponsoredPaylinkDeps): Promise<boolean> {
  try {
    return await withTimeout(
      (async () => {
        // The deployment has to offer the rail at all — an older one has no voucher slot.
        await claimSponsorRail(deps, RAIL_VOUCHER)
        const { sponsor } = await claimSponsorRail(deps, RAIL_REGISTERED)
        const user = deps.account.getAddress()
        const uses = await claimFpcSubscriptionUses(
          deps.wallet,
          sponsor.fpcAddress,
          sponsor.fpcArtifact,
          user,
          sponsor.railId,
        )
        if (uses >= 2) return true
        // A stored 0 is either no subscription (the create subscribes, full allowance) or an
        // allowance spent today; 1 covers the create alone.
        if (uses === 1) return false
        return !(await hasClaimFpcSubscription(
          deps.wallet,
          sponsor.fpcAddress,
          sponsor.fpcArtifact,
          user,
          sponsor.railId,
        ))
      })(),
      VOUCHER_CHECK_TIMEOUT_MS,
    )
  } catch {
    return false
  }
}

/**
 * Create a ClaimFPC-sponsored paylink (direct, or email-locked when `email` is
 * set); resolves once the funding tx lands. `voucher` gifts the link one sponsored transaction
 * out of the creator's allowance (`voucherAvailable` says whether it can).
 */
export function createSponsoredLink(
  deps: SponsoredPaylinkDeps,
  amountDisplay: string,
  onStage?: (stage: CreateStage) => void,
  opts: CreateLinkOptions = {},
): Promise<CreatedLink> {
  return runUserFlow(() => createSponsoredLinkFlow(deps, amountDisplay, onStage, opts), {
    operationId: opts.operationId,
  })
}

async function createSponsoredLinkFlow(
  deps: SponsoredPaylinkDeps,
  amountDisplay: string,
  onStage?: (stage: CreateStage) => void,
  opts: CreateLinkOptions = {},
): Promise<CreatedLink> {
  const { email, expiryDays = DEFAULT_CLAIM_WINDOW_DAYS, memo, voucher = false } = opts
  onStage?.("building")
  const svc = service(deps)
  const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
  // A link matters more than the gift riding it: a voucher rail that has rolled away since the
  // review sheet asked costs the recipient a cash-out, not the creator their link.
  const voucherRail = voucher ? await voucherSponsor(deps) : undefined
  await redeemPendingDeposits(deps)

  let emailInit: { address: string; registryAddress: AztecAddress; vkeyHash: Fr } | undefined
  if (email) {
    // The claim-side zkJWT proof is checked against this registry + vkey, bound
    // into the escrow note at deposit.
    const registryAddress = await deps.contractService.getContractAddress(
      DEFAULT_CONTRACTS.oidcKeyRegistry,
    )
    if (!registryAddress) {
      throw new Error(
        "Identity registry not available — email links can't be created on this network",
      )
    }
    emailInit = { address: email, registryAddress, vkeyHash: Fr.fromString(ZKJWT_VKEY_HASH) }
  }
  const flavor: LinkFlavor = email ? "email" : "direct"

  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const { atomic: amount, human } = parseEscrowAmount(amountDisplay, decimals)
  // A locked session would derive random secrets, and the signing ceremony that unlocks it runs
  // too late to help. Fail before any funds move.
  const masterSecret = await getAuthService().getSecretKey()
  if (!masterSecret) throw new Error("wallet is locked — unlock before creating a paylink")

  // Anchor the windows AFTER the passkey ceremony — a slow approval must not eat the grace
  // period the creator is promised. Proving/inclusion delay still shortens it, but that is
  // machine time, not a human wait.
  const chainNow = BigInt(await latestChainSeconds(deps.wallet.node))
  // The escrow address derives from the `(day, n, flavor)` nonce, not the deposit params, so a
  // block-quantised claim window is collision-free.
  const windowSeconds =
    email && EMAIL_CLAIM_WINDOW_OVERRIDE
      ? BigInt(EMAIL_CLAIM_WINDOW_OVERRIDE)
      : BigInt(expiryDays) * SECONDS_IN_A_DAY
  const graceSeconds = GRACE_PERIOD_OVERRIDE
    ? BigInt(GRACE_PERIOD_OVERRIDE)
    : PAYLINK_GRACE_PERIOD_SECONDS
  if (windowSeconds <= graceSeconds) {
    throw new Error(
      `paylink grace period (${graceSeconds}s) must be shorter than the claim window (${windowSeconds}s)`,
    )
  }
  const windows = paylinkWindows(chainNow, windowSeconds, graceSeconds)

  const row = await paylinkRow(deps, "paylink-create", PaylinkActionEnum.PAY, human, {
    flavor,
    to: email,
    memo,
  })
  const rowFields = (p: { secret: Fr; fallbackSecret: Fr }, url: string) => ({
    payToEmailSecret: p.secret.toString(),
    fallbackSecret: p.fallbackSecret.toString(),
    fromClaimable: Number(windows.fromClaimable),
    untilClaimable: Number(windows.untilClaimable),
    refundableUntil: Number(windows.refundableUntil),
    paylink: url,
  })
  const { params, link } = await runTrackedFlow(
    row,
    async ({ queueId, operationId }) => {
      // createSponsoredPaylink runs sign → prove → submit in one call; emit a coarse proving marker
      // around it (the fine-grained sheet is the passkey prompt itself).
      onStage?.("proving")
      let prepared: PaymentLink | undefined
      const created = await svc.createSponsoredPaylink(
        {
          amount,
          token: deps.tokenService.tokenAddress,
          window: windows,
          email: emailInit,
          memo,
          // Binds the paylink's secrets to the creator, so a refund needs only the link and the
          // passkey.
          masterSecret,
          ...(voucherRail ? { voucher: { railId: voucherRail.railId } } : {}),
        },
        sponsor,
        {
          operationId,
          // The fragment needs nothing from the funding tx, so the link exists before the passkey
          // prompt: the pending row carries it from here, and the caller can show it while the
          // proof runs.
          onPrepared: async (p) => {
            prepared = {
              ...linkShape(encodePaylinkInline(p), amount, decimals, flavor, email),
              memo,
            }
            await TxLifecycleService.getInstance().patchPaylinkSynthRow(
              queueId,
              rowFields(p, prepared.url),
            )
            opts.onLink?.(prepared)
          },
        },
      )
      if (!prepared) throw new Error("sponsored paylink create never prepared its link")
      // The row now carries the tx-bearing link: later copies let a claimer read the memo. The escrow
      // is already funded and the row holds the prepared link, so a failed save never fails the create.
      const landed: PaymentLink = {
        ...linkShape(encodePaylinkInline(created), amount, decimals, flavor, email),
        memo,
      }
      await TxLifecycleService.getInstance()
        .patchPaylinkSynthRow(queueId, rowFields(created, landed.url))
        .catch((e) => console.warn("paylink create: landed link not saved:", e))
      return { txHash: created.txHash, params: created, link: landed }
    },
    { operationId: opts.operationId, node: deps.wallet.node },
  )
  if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress, sponsor.railId)
  maybeRefuelFpc({ ...deps, fpc: { address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact } })
  onStage?.("submitting")
  emitPaylinkStage("created", flavor, deps, params.secret, amount, decimals)
  return { ...link, txHash: params.txHash }
}

/** The link already has a claim that is on its way, landed, or may have been sent. */
export class ClaimAlreadySentError extends Error {
  override readonly name = "ClaimAlreadySentError"
  constructor() {
    super("This link already has a claim that's sent or not yet confirmed.")
  }
}

/**
 * A cash-out of this link spends the same escrow note as a claim, and its record outlives the tab
 * that started it. Best-effort: a store that cannot be read must not block the claim, which the
 * escrow's single nullifier already protects.
 */
async function cashOutMayLand(params: PaylinkParams): Promise<boolean> {
  try {
    const store = getWithdrawalStore()
    await store.load()
    const paylinkId = paylinkIdentity(params)
    return store
      .list()
      .some(
        (r) =>
          r.paylinkId === paylinkId &&
          r.phase !== "failed" &&
          !(r.phase === "submitting" && abandoned(r.l2TxHash, r.startTime, r.operationId)),
      )
  } catch (e) {
    console.warn("reading this link's cash-outs failed:", e)
    return false
  }
}

/**
 * A row seeded before proving whose tab went away: no hash means nothing was ever sent, and the
 * sweeps that would fail it skip anything this young and only run when something mounts, so a tab
 * left open never revisits it. Without this the link stays refused on an escrow nobody spent.
 *
 * An operation still running owns its row however long its proof takes, so age alone is not enough
 * — a slow proof, or a clock that jumped forward, would otherwise read as abandoned.
 */
function abandoned(
  txHash: string | undefined,
  startedAt: number,
  operationId: string | undefined,
): boolean {
  if (txHash || (operationId && operationId === currentOperation()?.operationId)) return false
  return Date.now() - startedAt >= SEND_SUBMIT_TIMEOUT_MS
}

/** A reload or a reopened link must not claim again while an earlier claim of it may land. */
export async function refuseClaimedLink(fragment: string): Promise<void> {
  const params = decodePaylinkInline(fragment)
  const paylinkId = paylinkIdentity(params)
  const rows = await TransactionStorage.get(webStorage).getTransactions()
  const claimed = rows.some(
    (tx) =>
      (tx as Partial<PaylinkTransaction>).claimedPaylinkId === paylinkId &&
      (tx.status === "pending" || tx.status === "success" || isSubmittedUnconfirmed(tx)) &&
      !abandoned(tx.txHash, tx.timestamp, tx.operationId),
  )
  if (claimed || (await cashOutMayLand(params))) throw new ClaimAlreadySentError()
}

/**
 * Sponsored claim paying out to the active account. Email-flavored links additionally need
 * `zkProof` (a claimer-bound zkJWT proof — see `emailClaim.ts`); the claim enqueues a public
 * `assert_valid` view on the OidcKeyRegistry, so that contract is registered in the PXE first.
 */
export function claimSponsoredLink(
  deps: SponsoredPaylinkDeps,
  fragment: string,
  onStage?: (stage: CreateStage) => void,
  zkProof?: { vkey: string[]; proof: string[]; public_inputs: string[] },
  /** The screen's id for this claim, so its cancel controls reach it. */
  operationId?: string,
): Promise<string> {
  return runUserFlow(() => claimSponsoredLinkFlow(deps, fragment, onStage, zkProof, operationId), {
    operationId,
  })
}

/** Resolves to the claim tx hash. */
async function claimSponsoredLinkFlow(
  deps: SponsoredPaylinkDeps,
  fragment: string,
  onStage?: (stage: CreateStage) => void,
  zkProof?: { vkey: string[]; proof: string[]; public_inputs: string[] },
  operationId?: string,
): Promise<string> {
  onStage?.("building")
  const svc = service(deps)
  const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
  const params = decodePaylinkInline(fragment)
  const isEmail = params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail
  if (isEmail && !zkProof) {
    throw new Error("This link is locked to an email — sign in first to prove ownership")
  }
  if (isEmail) {
    await deps.contractService.registerContractWithName(DEFAULT_CONTRACTS.oidcKeyRegistry)
  }
  const flavor: LinkFlavor = isEmail ? "email" : "direct"
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const note = await readPaylinkNote(svc, params)
  const row = await paylinkRow(
    deps,
    "paylink-claim",
    PaylinkActionEnum.CLAIM,
    note && Number(formatUnits(note.amount, decimals)),
    { flavor, claimedPaylinkId: paylinkIdentity(params) },
  )
  const { txHash } = await runTrackedFlow(
    row,
    async ({ queueId, operationId }) => {
      onStage?.("proving")
      const txHash = await svc.claimSponsoredPaylink(params, sponsor, {
        operationId,
        ...(isEmail ? { zkProof } : {}),
      })
      // The row completes when this returns, so the memo has to land first. Read after the claim
      // dispatched: the read registers the escrow in PXE and collides with the claim's own. The
      // claim is already on chain, so a memo that fails to land never fails the claim.
      const memo = await readPaylinkMemo(svc, params)
      if (memo) {
        await TxLifecycleService.getInstance()
          .patchPaylinkSynthRow(queueId, { memo })
          .catch((e) => console.warn("paylink claim memo not saved:", e))
      }
      return { txHash }
    },
    { operationId, node: deps.wallet.node },
  )
  if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress, sponsor.railId)
  maybeRefuelFpc({ ...deps, fpc: { address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact } })
  onStage?.("submitting")
  await markCreateRowClaimed(params.secret.toString(), flavor, deps.account.getAddress().toString())
  emitPaylinkStage("claimed", flavor, deps, params.secret, note?.amount, decimals)
  return txHash
}

/** L1 claims in flight, by fragment: a second confirm while one proves joins it instead of re-burning. */
const inFlightL1Claims = new Map<string, Promise<WithdrawalRecord>>()

export function isL1ClaimInFlight(fragment: string): boolean {
  return inFlightL1Claims.has(fragment)
}

/**
 * Sponsored `claim_to_l1`: the escrow burns to `recipient` through the portal and
 * the result is tracked as a withdrawal — the record is seeded pre-sign, marked mined, and armed on
 * the chain watcher exactly like a balance withdrawal, swap route included (a non-DAI output burns
 * to the planned escrow with the deploy broadcast riding the burn). No paylink queue row is
 * written; the withdrawal record is the activity row. A create row this device made is still
 * marked claimed.
 */
export function claimLinkToL1(
  deps: SponsoredPaylinkDeps,
  fragment: string,
  recipient: Address,
  screener: AddressScreener,
  onStage: (stage: WithdrawStage) => void,
  recipientAlias?: string,
  receiveAsset: WithdrawalReceiveAsset = "DAI",
  /** Live quote at confirm time; persisted so the detail sheet can show the output estimate. */
  quote?: SwapCommit,
  zkProof?: PaylinkL1Proof,
  /** A leg planned ahead of the burn (an email proof binds to its escrow); planned here otherwise. */
  swap?: SwapLeg,
): Promise<WithdrawalRecord> {
  const live = inFlightL1Claims.get(fragment)
  if (live) return live
  const run = runUserFlow(() =>
    claimLinkToL1Flow(
      deps,
      fragment,
      recipient,
      screener,
      onStage,
      recipientAlias,
      receiveAsset,
      quote,
      zkProof,
      swap,
    ),
  ).finally(() => inFlightL1Claims.delete(fragment))
  inFlightL1Claims.set(fragment, run)
  return run
}

/** The swap leg of a link claim, sized off the escrow note's `amount` (the link carries none). */
export function planLinkClaimSwap(
  deps: Pick<SponsoredPaylinkDeps, "wallet">,
  amount: bigint,
  recipient: Address,
  receiveAsset: WithdrawalReceiveAsset,
  quote?: SwapCommit,
): Promise<SwapLeg | undefined> {
  return planSwapLeg(deps.wallet, receiveAsset, recipient, amount, quote)
}

async function claimLinkToL1Flow(
  deps: SponsoredPaylinkDeps,
  fragment: string,
  recipient: Address,
  screener: AddressScreener,
  onStage: (stage: WithdrawStage) => void,
  recipientAlias?: string,
  receiveAsset: WithdrawalReceiveAsset = "DAI",
  quote?: SwapCommit,
  zkProof?: PaylinkL1Proof,
  planned?: SwapLeg,
): Promise<WithdrawalRecord> {
  onStage("building")
  await refuseClaimedLink(fragment)
  const network = getConfig().network
  const params = decodePaylinkInline(fragment)
  const flavor: LinkFlavor =
    params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct"
  const svc = service(deps)
  // The burn spends the escrow note and the fee comes off it. A note that cannot clear the fee
  // would revert, or leave the recipient nothing — refuse up front, and take the mined burn's
  // figures as the truth below.
  const note = await readPaylinkNote(svc, params)
  if (!note) throw new Error("Couldn't read this link's balance — try again")
  const amount = note.amount
  const fpcFundingCut = await currentFpcFundingCut()
  const fee = WITHDRAW_PROCESSOR_TIP + fpcFundingCut
  if (amount <= fee) {
    throw new Error("This link holds too little to cover the withdrawal fee")
  }
  // Same commit-point screen as a balance withdrawal: oxide's relayer enforces the policy at
  // batching time, where a blocked recipient means a burned-but-never-finalized withdrawal.
  const verdict = await screener.screen(recipient)
  if (!verdict.compliant) {
    throw new Error(verdict.reason?.message ?? "This address can't receive withdrawals")
  }
  const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
  // The escrow is sized off the note; the burn refuses to sign if the note holds anything else.
  const swap = planned ?? (await planLinkClaimSwap(deps, amount, recipient, receiveAsset, quote))
  const store = getWithdrawalStore()
  await store.load()
  const token = await deps.tokenService.fetchTokenInformation()
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const operationId = nextOperationId("paylink-claim")
  const localId = newWithdrawalLocalId()
  const record = await store.create({
    localId,
    operationId,
    recipient,
    recipientProvenance: "saved-recipient",
    recipientAlias: recipientAlias?.trim() || undefined,
    source: "paylink",
    paylinkId: paylinkIdentity(params),
    amount: formatUnits(amount - fee, decimals),
    rawAmount: amount.toString(),
    processorTip: WITHDRAW_PROCESSOR_TIP.toString(),
    fpcFundingCut: fpcFundingCut.toString(),
    tokenSymbol: token.symbol,
    phase: "submitting",
    startTime: Date.now(),
    deployment: await currentDeployment(),
    ...swapRecordFields(swap, quote),
  })
  let burn: { txHash: string; blockNumber: number }
  const submission = trackPaylinkSubmission(store, localId, operationId)
  try {
    if (getConfig().network !== network) throw new Error("Network changed — reopen the link")
    onStage("proving")
    // Off the persisted record, so what the burn pays can never drift from what was written.
    burn = await svc.claimSponsoredPaylinkToL1(
      params,
      EthAddress.fromString(withdrawalRecipients(record).release),
      {
        processorTip: WITHDRAW_PROCESSOR_TIP,
        proverTip: 0n,
        ...(swap ? { teeUnsignedInteractions: [swap.broadcast] } : {}),
      },
      sponsor,
      { operationId, zkProof },
    )
  } catch (err) {
    const pending = await submission.recover(deps.wallet.node)
    if (pending) {
      await ensureWithdrawalTracker(deps.wallet)
        .then((tracker) => tracker?.watch(pending))
        .catch(() => {})
      return pending
    }
    const message = err instanceof Error ? err.message : "Withdrawal failed"
    // A cancel thrown from the "proving" stage callback lands before the burn: drop the seed
    // rather than leaving a failed row behind. A known broadcast hash is preserved above.
    if (message === "Cancelled" || isPasskeyCancelled(err))
      await store.remove(localId).catch(() => {})
    else await store.patch(localId, { phase: "failed", error: message }).catch(() => {})
    throw err
  } finally {
    await submission.stop()
  }
  // Mined. The burn is irreversible, so nothing below may fail the record: the tracker resumes
  // from `l2_mined` on the next boot if any of the bookkeeping throws.
  onStage("submitting")
  const published = await publishedBurn(deps.wallet.node, burn.txHash).catch(() => undefined)
  const mined = await store.markMined(
    localId,
    burn.txHash,
    burn.blockNumber,
    (published?.amount ?? amount).toString(),
    (published?.processorTip ?? WITHDRAW_PROCESSOR_TIP).toString(),
  )
  try {
    if (published && published.amount !== amount) {
      await store.patch(localId, {
        phase: mined.phase,
        amount: withdrawalAmounts(mined).netDisplay,
      })
    }
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress, sponsor.railId)
    maybeRefuelFpc({ ...deps, fpc: { address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact } })
    const tracker = await ensureWithdrawalTracker(deps.wallet)
    await tracker?.watch(mined)
    await markCreateRowClaimed(
      params.secret.toString(),
      flavor,
      deps.account.getAddress().toString(),
    )
    void upsertSavedL1WalletContact({ address: recipient, name: recipientAlias })
    emitPaylinkStage("claimed", flavor, deps, params.secret, amount, decimals)
  } catch (e) {
    console.warn(
      "paylink claim_to_l1 mined; post-mine bookkeeping failed, tracking resumes on boot",
      e,
    )
  }
  return mined
}

/**
 * Sponsored reclaim of an expired, unclaimed EMAIL link back to its creator. Web links deposit
 * with from_claimable = 0, so the only refund window is post-expiry (`refund_post_claim`);
 * the escrow consumes the creator's authwit and pays the note's bound sender.
 * Sponsored recovery of an unclaimed link by its creator: cancel inside the refund window, or
 * reclaim after expiry. Both flavors share the sender-authorized refund; the escrow consumes the
 * creator's authwit, pays the note's bound sender, and decides the branch from chain time.
 * Recorded as a refund since the funds come back.
 */
export function recoverSponsoredLink(
  deps: SponsoredPaylinkDeps,
  fragment: string,
  onStage?: (stage: CreateStage) => void,
  /** The modal's id for this refund, so its Stop reaches it. */
  operationId?: string,
): Promise<void> {
  return runUserFlow(() => recoverSponsoredLinkFlow(deps, fragment, onStage, operationId), {
    operationId,
  })
}

/**
 * The escrow refunds the token baked into its note. For a link created on a retired deployment
 * that is the historic l2Token, so the refund runs through that generation's token service, TEE
 * signer and ClaimFPC; a row without a token, on the current token, or on a delisted one keeps the
 * live deps.
 */
export async function refundDepsForRow(
  deps: SponsoredPaylinkDeps,
  row: PaylinkTransaction | null,
): Promise<{ deps: SponsoredPaylinkDeps; tuple?: OxideEnvTuple }> {
  const tokenAddress = row?.tokenAddress
  const current = deps.tokenService.tokenAddressOrNull?.toString()
  if (!tokenAddress || !current || tokenAddress.toLowerCase() === current.toLowerCase()) {
    return { deps }
  }
  const historic = await findHistoricTuple(tokenAddress)
  if (!historic) {
    console.warn(
      `[paylink] refund token ${tokenAddress} is not a listed deployment; using live deps`,
    )
    return { deps }
  }
  const context = await historicTokenContext(deps.wallet, deps.account, historic)
  return { deps: { ...deps, ...context }, tuple: historic }
}

async function recoverSponsoredLinkFlow(
  liveDeps: SponsoredPaylinkDeps,
  fragment: string,
  onStage?: (stage: CreateStage) => void,
  operationId?: string,
): Promise<void> {
  onStage?.("building")
  const params = decodePaylinkInline(fragment)
  const flavor: LinkFlavor =
    params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct"
  // The offer was made from a polled tip that may be seconds old; the refund tx expires at
  // `refundable_until` unless the link is already past expiry. Re-read once before anything is
  // proven or recorded.
  const [row, now] = await Promise.all([
    creatorRowFor(fragment),
    latestChainSeconds(liveDeps.wallet.node),
  ])
  const { deps, tuple } = await refundDepsForRow(liveDeps, row)
  const svc = service(deps)
  const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED, { tuple })
  const expired = row?.untilClaimable != null && now > row.untilClaimable
  if (!expired && row?.refundableUntil != null && !canCancelAt(row.refundableUntil, now)) {
    throw new PaylinkWindowClosedError()
  }
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  // The link carries no amount; the create row does.
  const rowAmount = row?.token?.amount
  const pending = await paylinkRow(
    deps,
    "paylink-refund",
    PaylinkActionEnum.CLAIM_BACK,
    rowAmount,
    {
      flavor,
    },
  )
  const { txHash } = await runTrackedFlow(
    pending,
    async ({ operationId }) => {
      onStage?.("proving")
      const txHash = await svc.refundSponsoredPaylink(params, sponsor, { operationId })
      return { txHash }
    },
    { operationId, node: liveDeps.wallet.node },
  )
  if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress, sponsor.railId)
  maybeRefuelFpc({ ...deps, fpc: { address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact } })
  onStage?.("submitting")
  await markCreateRowRefunded(
    params.secret.toString(),
    flavor,
    deps.account.getAddress().toString(),
    txHash,
  )
  emitPaylinkStage(
    "refunded",
    flavor,
    deps,
    params.secret,
    rowAmount == null ? undefined : parseUnits(String(rowAmount), decimals),
    decimals,
  )
}

function linkShape(
  fragment: string,
  amount: bigint | undefined,
  decimals: number,
  flavor: LinkFlavor,
  email?: string,
  txHash?: string,
): PaymentLink {
  return {
    url: `${location.origin}/link#${fragment}`,
    fragment,
    amount: amount === undefined ? undefined : formatUnits(amount, decimals),
    status: "unclaimed",
    flavor,
    email,
    txHash,
  }
}

/**
 * Decode a link fragment into its display shape — no wallet needed. The fragment names the flavor
 * and nothing else to show: amount, email, memo and funding tx wait for `viewLink` to read the
 * escrow. Status starts unclaimed until `viewLink` reads the nullifier.
 */
export function decodeLink(fragment: string): PaymentLink {
  const params = decodePaylinkInline(fragment)
  return linkShape(
    fragment,
    undefined,
    tokenDecimalsForNetwork(getConfig().network),
    params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct",
  )
}

/**
 * Funnel top for the claim side, fired once per shown link — the /link page, or Home's claim
 * prompt for a handed-off signed-in visitor. The fragment gives the join key and the flavor, so
 * this needs no PXE and no account — only the active network's rollup address. The amount lives
 * on chain, so this stage carries no bucket. Consent-gated inside firePaylinkEvent; never throws.
 */
export function emitLinkOpened(rollupAddress: string, fragment: string): void {
  try {
    const params = decodePaylinkInline(fragment)
    const flavor: LinkFlavor =
      params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct"
    void paylinkPh({ rollupAddress, secret: params.secret })
      .then((ph) =>
        firePaylinkEvent({
          stage: "link_opened",
          flavor,
          amount_bucket: "unknown",
          paylink_ph: ph,
        }),
      )
      .catch(() => {})
  } catch {
    // Malformed fragment: the screen shows its own error card; nothing to report.
  }
}

/**
 * `PaylinkService` requires an Account/TokenService in its constructor, but
 * `isPaylinkClaimed` only uses wallet.node + contractService. Placeholder keeps
 * the status path runnable before passkey unlock.
 */
function statusService(deps: ViewLinkDeps): PaylinkService {
  const sender =
    deps.account ?? ({ getAddress: () => AztecAddress.ZERO } as unknown as ObsidionAccount)
  const tokenService = deps.tokenService ?? ({} as TokenService)
  return new PaylinkService(deps.wallet, sender, tokenService, deps.contractService)
}

/**
 * Decode a link + read its on-chain status via the paylink nullifier tree
 * (`PaylinkService.isPaylinkClaimed`). Needs only wallet + contractService — no
 * passkey. `resolveLink` also unpacks `from_claimable` so `/link` can withhold Claim
 * during grace; the placeholder sender is enough to reconstruct the escrow.
 */
export async function viewLink(deps: ViewLinkDeps, fragment: string): Promise<PaymentLink> {
  const params = decodePaylinkInline(fragment)
  const link = decodeLink(fragment)
  const svc = statusService(deps)
  const claimed = await svc.isPaylinkClaimed(params)
  if (claimed) return { ...link, status: "claimed" }
  try {
    // The note read is a PXE simulation that can wait on block sync (the PXE trails the tip; a
    // just-created escrow's note is unreadable until the chain moves on). Bound it so a stalled
    // read cannot pin the screen's status check; without it the link shows as claimable now and
    // the contract still gates the claim.
    const resolved = await withTimeout(svc.resolveLink(params, deps.account), NOTE_READ_TIMEOUT_MS)
    const decimals = tokenDecimalsForNetwork(getConfig().network)
    return {
      ...link,
      status: "unclaimed",
      amount: formatUnits(resolved.note.amount, decimals),
      claimableFrom: resolved.note.claimableFrom,
      memo: resolved.memo,
      email: resolved.email,
      commitment: resolved.commitment.toString(),
      txHash: resolved.txHash,
    }
  } catch {
    // Note sync failed but nullifier says unclaimed — no amount to show; the watcher retries.
  }
  return { ...link, status: "unclaimed" }
}
