/**
 * Web glue for the ClaimFPC-sponsored paylink rail (direct + email-locked
 * create; claim is direct-only — the email claim needs a zkJWT proof and runs
 * in the app). The sponsored create/claim/view orchestration lives in the
 * shared `PaylinkService` (converged with mobile); this module only supplies
 * the web-specific inputs: the ClaimFPC sponsor context (via
 * `claimSponsorContext`), the localStorage-parked
 * funding-deposit redemption, and the amount/link formatting. Screens build
 * `PaylinkService` from the shared front-core contexts and call these helpers.
 */
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { formatUnits } from "viem"
import {
  PaylinkService,
  ContractService,
  encodePaylinkInline,
  decodePaylinkInline,
  nextOperationId,
  PaylinkActionEnum,
  QueueStatus,
  TokenService,
  type ObsidionAccount,
  type ObsidionWallet,
  type TeeSigner,
} from "@obsidion/sdk"
import {
  DEFAULT_CONTRACTS,
  tokenDecimalsForNetwork,
  ZKJWT_VKEY_HASH,
} from "@obsidion/core/constants"
import {
  parseEscrowAmount,
  TransactionStorage,
  TxLifecycleService,
  type PaylinkTransaction,
} from "@obsidion/front-core"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { getOxideTuple } from "../../config/oxideTuple"
import { amountBucket, firePaylinkEvent, paylinkPh, type PaylinkEvent } from "../../lib/analytics"
import { getConfig } from "../../config/env"
import { maybeRefuelFpc } from "../fees/fpcRefuel"
import { claimSponsorContext, noteSubscribed } from "../onboarding/accountSetup"
import type { CreateStage, LinkFlavor, PaymentLink } from "./types"

/** How long a fresh link stays claimable. */
const CLAIM_WINDOW_SECONDS = 30n * 86400n
/** E2e-only: shortens EMAIL links' claim window so the post-expiry reclaim is testable
 * without waiting out the real window. Production builds leave it unset. */
const EMAIL_CLAIM_WINDOW_OVERRIDE = import.meta.env.VITE_E2E_EMAIL_CLAIM_WINDOW_SECONDS as
  | string
  | undefined
const PENDING_DEPOSITS_KEY = "webwallet.pendingDeposits"

export interface SponsoredPaylinkDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  tokenService: TokenService
  contractService: ContractService
  teeSigner: TeeSigner
  /** Active network's rollup address (hydrated by AztecContext at boot) — a `paylinkPh` input. */
  rollupAddress: string
  /**
   * BY_ADDRESS targets the sponsoring ClaimFPC policy must cover. Set (with a matching historic
   * `tokenService`) when acting on a link from a retired oxide deployment, so the retired
   * generation's FPC sponsors instead of the current one. Omit for current-generation links.
   */
  sponsorTargets?: AztecAddress[]
}

/** Wallet + contract service are enough for the nullifier status read (no passkey). */
export interface ViewLinkDeps {
  wallet: ObsidionWallet
  contractService: ContractService
  /** When present, refine the display amount from the escrow note. */
  account?: ObsidionAccount
  tokenService?: TokenService
}

interface PendingDeposit {
  leafIndex: string
  amount: string
  recipient: string
  messageSecret: string
}

/**
 * Deps for acting on the deployment that holds `row`'s escrow. A row whose `tokenAddress` is not
 * the current l2Token lives on a retired oxide deployment: pin the token service to it and select
 * the retired generation's ClaimFPC via `sponsorTargets`. Rows without a `tokenAddress` predate
 * roll tracking and are treated as current.
 */
export async function paylinkDepsForRow(
  deps: SponsoredPaylinkDeps,
  row: Pick<PaylinkTransaction, "tokenAddress">,
): Promise<SponsoredPaylinkDeps> {
  if (!row.tokenAddress) return deps
  const current = await getOxideTuple(getConfig())
  if (current.l2Token?.toLowerCase() === row.tokenAddress.toLowerCase()) return deps
  const historicToken = AztecAddress.fromStringUnsafe(row.tokenAddress)
  return {
    ...deps,
    tokenService: await TokenService.create(
      deps.wallet,
      deps.account,
      historicToken,
      deps.teeSigner,
    ),
    sponsorTargets: [historicToken],
  }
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
 * Redeem funding deposits parked in localStorage by `pnpm sandbox:fund-asserted`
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
 * Activity rows ride the same TxLifecycleService → TransactionStorage path as mobile: a
 * Pending PaylinkTransaction row before sign/prove, txHash (+ paylink fields) patched after
 * submit. No lifecycle poller runs on web, so the row is terminalized here as soon as the
 * sponsored call resolves.
 */
export async function startPaylinkRow(
  deps: SponsoredPaylinkDeps,
  svc: PaylinkService,
  kind: "paylink-create" | "paylink-claim" | "paylink-refund",
  action: PaylinkActionEnum.PAY | PaylinkActionEnum.CLAIM | PaylinkActionEnum.CLAIM_BACK,
  amountHuman: number,
  opts?: { flavor?: LinkFlavor; to?: string },
): Promise<string> {
  TransactionStorage.get(webStorage)
  const lifecycle = TxLifecycleService.getInstance()
  const queueId = await lifecycle.startTrackingTx(action, 240_000, svc)
  const token = await deps.tokenService.fetchTokenInformation()
  await lifecycle.recordPreSubmitPaylinkRow(queueId, nextOperationId(kind), {
    action,
    flavor: opts?.flavor ?? "direct",
    kind,
    ...(opts?.to !== undefined ? { to: opts.to } : {}),
    token: {
      symbol: token.symbol,
      name: token.name,
      address: token.address,
      logo: "",
      amount: amountHuman,
      decimals: token.decimals,
      // Single USD-pegged asset; the activity feed multiplies amount × price.
      price: 1,
      hasUnknownAmount: false,
    },
    obsidionAccountAddress: deps.account.getAddress().toString(),
    tokenAddress: token.address,
  })
  return queueId
}

export async function finishPaylinkRow(
  queueId: string,
  txHash: string,
  paylinkFields?: Parameters<TxLifecycleService["patchPaylinkSynthRow"]>[1],
): Promise<void> {
  const lifecycle = TxLifecycleService.getInstance()
  await lifecycle.patchTxHashForQueue(queueId, txHash)
  if (paylinkFields) await lifecycle.patchPaylinkSynthRow(queueId, paylinkFields)
  lifecycle.completeTransaction(queueId, QueueStatus.SUCCESS, txHash)
}

export function failPaylinkRow(queueId: string, error: unknown): void {
  TxLifecycleService.getInstance().completeTransaction(
    queueId,
    QueueStatus.FAILED,
    undefined,
    error instanceof Error ? error.message : String(error),
  )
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
  taggingPublicKey: { toBuffer(): Uint8Array },
  amount: bigint,
  decimals: number,
): void {
  void paylinkPh({ rollupAddress: deps.rollupAddress, taggingPublicKey })
    .then((ph) =>
      firePaylinkEvent({
        stage,
        flavor,
        amount_bucket: amountBucket(amount, decimals),
        paylink_ph: ph,
      }),
    )
    .catch(() => {})
}

/**
 * Create a ClaimFPC-sponsored paylink (direct, or email-locked when `email` is
 * set); returns the self-contained share link.
 */
export async function createSponsoredLink(
  deps: SponsoredPaylinkDeps,
  amountDisplay: string,
  onStage?: (stage: CreateStage) => void,
  email?: string,
): Promise<PaymentLink> {
  onStage?.("building")
  const svc = service(deps)
  const sponsor = await claimSponsorContext(deps, { targets: deps.sponsorTargets })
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
  const block = await deps.wallet.node.getBlock("latest" as never)
  if (!block) throw new Error("no L2 block — is the node running?")
  // The escrow address derives from the `(day, n, flavor)` nonce, not the deposit params, so a
  // block-quantised claim window is collision-free.
  const windowSeconds =
    email && EMAIL_CLAIM_WINDOW_OVERRIDE
      ? BigInt(EMAIL_CLAIM_WINDOW_OVERRIDE)
      : CLAIM_WINDOW_SECONDS
  const until = block.header.globalVariables.timestamp + windowSeconds

  // Web holds no MSK at rest — a locked session would derive random secrets, and the signing
  // ceremony that unlocks it runs too late to help. Fail before any funds move.
  const masterSecret = await getAuthService().getSecretKey()
  if (!masterSecret) throw new Error("wallet is locked — unlock before creating a paylink")

  const queueId = await startPaylinkRow(deps, svc, "paylink-create", PaylinkActionEnum.PAY, human, {
    flavor,
    to: email,
  })
  // createSponsoredPaylink runs sign → prove → submit in one call; emit a coarse
  // proving marker around it (the fine-grained sheet is the passkey prompt itself).
  onStage?.("proving")
  let params: Awaited<ReturnType<PaylinkService["createSponsoredPaylink"]>>
  let link: PaymentLink
  try {
    params = await svc.createSponsoredPaylink(
      {
        amount,
        token: deps.tokenService.tokenAddress,
        until_claimable: until,
        email: emailInit,
        // Binds the paylink's secrets to the creator, so a refund needs only the link and the
        // passkey.
        masterSecret,
      },
      sponsor,
      // Correlates the TEE and prove benchmark legs → one tx_timing analytics event.
      { operationId: nextOperationId("paylink-create") },
    )
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress)
    maybeRefuelFpc({ ...deps, fpc: { address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact } })
    onStage?.("submitting")
    const fragment = encodePaylinkInline(params)
    link = linkShape(fragment, amount, decimals, flavor, email)
    await finishPaylinkRow(queueId, params.txHash, {
      payToEmailSecret: params.secret.toString(),
      partialAddress: params.initHash.toString(),
      taggingSecret: params.taggingSecret?.toString(),
      // The sponsored deposit passes from_claimable = 0 (claimable immediately).
      fromClaimable: 0,
      untilClaimable: Number(until),
      paylink: link.url,
    })
  } catch (e) {
    failPaylinkRow(queueId, e)
    throw e
  }
  emitPaylinkStage("created", flavor, deps, params.taggingPublicKey, amount, decimals)
  return link
}

/**
 * Sponsored claim paying out to the active account. Email-flavored links additionally need
 * `zkProof` (a claimer-bound zkJWT proof — see `emailClaim.ts`); the claim enqueues a public
 * `assert_valid` view on the OidcKeyRegistry, so that contract is registered in the PXE first.
 */
export async function claimSponsoredLink(
  deps: SponsoredPaylinkDeps,
  fragment: string,
  onStage?: (stage: CreateStage) => void,
  zkProof?: { vkey: string[]; proof: string[]; public_inputs: string[] },
): Promise<void> {
  onStage?.("building")
  const svc = service(deps)
  const sponsor = await claimSponsorContext(deps, { targets: deps.sponsorTargets })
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
  const queueId = await startPaylinkRow(
    deps,
    svc,
    "paylink-claim",
    PaylinkActionEnum.CLAIM,
    Number(formatUnits(params.amount, decimals)),
    { flavor },
  )
  onStage?.("proving")
  try {
    const txHash = await svc.claimSponsoredPaylink(params, sponsor, {
      operationId: nextOperationId("paylink-claim"),
      ...(isEmail ? { zkProof } : {}),
    })
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress)
    maybeRefuelFpc({ ...deps, fpc: { address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact } })
    onStage?.("submitting")
    await finishPaylinkRow(queueId, txHash)
    await markCreateRowClaimed(
      params.secret.toString(),
      flavor,
      deps.account.getAddress().toString(),
    )
  } catch (e) {
    failPaylinkRow(queueId, e)
    throw e
  }
  emitPaylinkStage("claimed", flavor, deps, params.taggingPublicKey, params.amount, decimals)
}

/**
 * Sponsored reclaim of an expired, unclaimed EMAIL link back to its creator. Web links deposit
 * with from_claimable = 0, so the only refund window is post-expiry (`refund_post_claim`);
 * the escrow consumes the creator's authwit and pays the note's bound sender.
 */
export async function refundSponsoredLink(
  deps: SponsoredPaylinkDeps,
  fragment: string,
  onStage?: (stage: CreateStage) => void,
): Promise<void> {
  onStage?.("building")
  const svc = service(deps)
  const sponsor = await claimSponsorContext(deps, { targets: deps.sponsorTargets })
  const params = decodePaylinkInline(fragment)
  if (params.paylinkType !== DEFAULT_CONTRACTS.paylinkEmail) {
    throw new Error("Only email-locked links are reclaimed this way")
  }
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const queueId = await startPaylinkRow(
    deps,
    svc,
    "paylink-refund",
    PaylinkActionEnum.CLAIM_BACK,
    Number(formatUnits(params.amount, decimals)),
    { flavor: "email" },
  )
  onStage?.("proving")
  try {
    const txHash = await svc.refundSponsoredPaylink(params, false, sponsor, {
      operationId: nextOperationId("paylink-refund"),
    })
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress)
    maybeRefuelFpc({ ...deps, fpc: { address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact } })
    onStage?.("submitting")
    await finishPaylinkRow(queueId, txHash)
    await markCreateRowRefunded(
      params.secret.toString(),
      "email",
      deps.account.getAddress().toString(),
      txHash,
    )
  } catch (e) {
    failPaylinkRow(queueId, e)
    throw e
  }
  emitPaylinkStage("refunded", "email", deps, params.taggingPublicKey, params.amount, decimals)
}

/**
 * Sponsored cancel of a direct link the creator still holds the window on: `PaylinkDirect.claim`
 * takes an explicit recipient, so the creator claims their own escrow back to their own account.
 * Recorded as a refund (CLAIM_BACK row + the create row flipped) since the funds come back.
 */
export async function cancelSponsoredLink(
  deps: SponsoredPaylinkDeps,
  fragment: string,
  onStage?: (stage: CreateStage) => void,
): Promise<void> {
  onStage?.("building")
  const svc = service(deps)
  const sponsor = await claimSponsorContext(deps, { targets: deps.sponsorTargets })
  const params = decodePaylinkInline(fragment)
  if (params.paylinkType !== DEFAULT_CONTRACTS.paylinkDirect) {
    throw new Error("Only direct links are cancelled this way")
  }
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const queueId = await startPaylinkRow(
    deps,
    svc,
    "paylink-refund",
    PaylinkActionEnum.CLAIM_BACK,
    Number(formatUnits(params.amount, decimals)),
    { flavor: "direct" },
  )
  onStage?.("proving")
  try {
    const txHash = await svc.claimSponsoredPaylink(params, sponsor, {
      operationId: nextOperationId("paylink-refund"),
    })
    if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress)
    onStage?.("submitting")
    await finishPaylinkRow(queueId, txHash)
    await markCreateRowRefunded(
      params.secret.toString(),
      "direct",
      deps.account.getAddress().toString(),
      txHash,
    )
  } catch (e) {
    failPaylinkRow(queueId, e)
    throw e
  }
  emitPaylinkStage("refunded", "direct", deps, params.taggingPublicKey, params.amount, decimals)
}

function linkShape(
  fragment: string,
  amount: bigint,
  decimals: number,
  flavor: LinkFlavor,
  email?: string,
): PaymentLink {
  return {
    url: `${location.origin}/link#${fragment}`,
    fragment,
    amount: formatUnits(amount, decimals),
    status: "unclaimed",
    flavor,
    email,
  }
}

/**
 * Decode a link fragment into its display shape — no wallet needed (a
 * not-yet-onboarded visitor can still see the amount, formatted with the
 * network token's decimals since no token service exists yet). Status starts
 * unclaimed until `viewLink` reads the paylink nullifier.
 */
export function decodeLink(fragment: string): PaymentLink {
  const params = decodePaylinkInline(fragment)
  return linkShape(
    fragment,
    params.amount,
    tokenDecimalsForNetwork(getConfig().network),
    params.paylinkType === DEFAULT_CONTRACTS.paylinkEmail ? "email" : "direct",
    params.email,
  )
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
 * passkey. When unlocked, refine the amount from the escrow note.
 */
export async function viewLink(deps: ViewLinkDeps, fragment: string): Promise<PaymentLink> {
  const params = decodePaylinkInline(fragment)
  const link = decodeLink(fragment)
  const svc = statusService(deps)
  const claimed = await svc.isPaylinkClaimed(
    params.paylinkType as never,
    params.initHash,
    params.secret,
    params.taggingPublicKey,
  )
  if (claimed) return { ...link, status: "claimed" }
  if (deps.account && deps.tokenService) {
    try {
      const note = await svc.sync_note(
        params.paylinkType as never,
        params.secret,
        params.initHash,
        params.taggingPublicKey,
        deps.account,
      )
      const decimals = tokenDecimalsForNetwork(getConfig().network)
      return { ...link, status: "unclaimed", amount: formatUnits(note.amount, decimals) }
    } catch {
      // Note sync failed but nullifier says unclaimed — keep the decoded amount.
    }
  }
  return { ...link, status: "unclaimed" }
}
