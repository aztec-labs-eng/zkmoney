/**
 * Paylink failure handling (create / claim / reclaim / status / sign-in), in two stages:
 *
 *   thrown value → normalizePaylinkFailure() → PaylinkFailure → presentPaylinkFailure()
 *
 * Normalization is a COMPATIBILITY ADAPTER over layers that expose no stable error codes — Noir
 * asserts, the SDK, oxide's TEE signer, Google OAuth, browser/WASM runtimes. Matching their
 * human-readable messages is inherently brittle (any layer may reword), which is why it is
 * quarantined here: one table, revalidated when the vendor pin moves. The durable fix is stable
 * codes at the producer (typed errors in owned TS layers; `PL_*` assert identifiers in the
 * contracts — a redeploy-time change, since assert strings are baked into deployed classes).
 * Matching works today because Aztec's `SimulationError` preserves assert text verbatim
 * (`Assertion failed: <message> '<source>'`), and matching walks the `cause` chain so a wrapped
 * error still classifies.
 *
 * Presentation is a plain code → copy record, exhaustively checked by TypeScript and the natural
 * seam for localization. The analytics label is the same normalized code (`PaylinkFailureCode`, a
 * closed literal set) — error text never leaves the device, and there is no second classifier to
 * drift against.
 *
 * `Timestamp mismatch.` is the one message that means different things in different flows (claim:
 * expired; reclaim: not expired yet), which is why normalization rules can pin themselves to a
 * flow.
 */
import { showErrorModal, showReportableError } from "../../errors/errorModal"
import { fireEvent, type PaylinkFailureCode } from "../../lib/analytics"

export type PaylinkFlow = "create" | "claim" | "reclaim" | "status" | "signin"

type CancelledCode = "signin_cancelled" | "user_cancelled"
/** Codes with mapped presentation — everything except the structural outcomes. */
type MappedCode = Exclude<PaylinkFailureCode, "unknown" | CancelledCode>

export type PaylinkFailure =
  /** The user backed out on purpose; not a failure at all. */
  | { kind: "cancelled"; code: CancelledCode; cause: unknown }
  /** A recognised failure with its own copy and recovery guidance. */
  | { kind: "expected"; code: MappedCode; cause: unknown }
  /** Nothing matched. The raw message is never shown as primary copy — it may carry URLs,
   *  addresses or provider internals — only behind Copy/Report. */
  | { kind: "unexpected"; code: "unknown"; cause: unknown }

interface Rule {
  match: RegExp
  code: MappedCode | CancelledCode
  /** Restrict to these flows. Absent = every flow. */
  flows?: PaylinkFlow[]
}

/**
 * First match wins, so specific patterns precede general ones — in particular the registry,
 * chunk-load and proving rules sit above the catch-all network and WASM buckets, whose patterns
 * would otherwise swallow them.
 */
const RULES: Rule[] = [
  // ── Deliberate: not a failure ────────────────────────────────────────────────────────────────
  { match: /sign-in was cancelled/, code: "signin_cancelled" },

  // ── Wallet / session ─────────────────────────────────────────────────────────────────────────
  { match: /wallet is locked|MSK is not available|no account for this session/, code: "wallet_locked" },
  { match: /still loading|[Ww]allet not ready/, code: "wallet_not_ready" },
  { match: /no passkey on this device/, code: "passkey_missing" },
  {
    match: /returned no key material|returned no PRF output|no PRF output/,
    code: "passkey_no_key_material",
  },
  // WebAuthn's user-dismissed / not-allowed shape (message differs per browser; the name rides
  // String(DOMException)). Fires on the sign-in prompt and on the claim-time authwit assertion.
  {
    match: /NotAllowedError|operation either timed out or was not allowed/,
    code: "passkey_declined",
  },
  { match: /user account instance not registered in PXE/, code: "account_not_local" },

  // ── The link itself ──────────────────────────────────────────────────────────────────────────
  { match: /Invalid paylink link/, code: "link_malformed" },
  { match: /does not match the supplied secret material/, code: "link_tampered" },
  { match: /Incorrect commitment to claim/, code: "link_note_mismatch" },
  // Not on create: a fresh link's nullifier collision is a slot race, never a spent link.
  {
    match: /Existing nullifier|duplicate nullifier|already exists in the tree/,
    code: "link_already_spent",
    flows: ["claim", "reclaim", "status"],
  },
  { match: /predates commitment hashes/, code: "link_legacy" },

  // ── Claim window ─────────────────────────────────────────────────────────────────────────────
  // Both sides of the window assert the same string; only the flow tells them apart.
  { match: /Timestamp mismatch/, code: "link_expired", flows: ["claim"] },
  { match: /Timestamp mismatch/, code: "reclaim_too_early", flows: ["reclaim"] },
  { match: /not the sender of the note/, code: "reclaim_not_sender" },

  // ── ClaimFPC sponsorship ─────────────────────────────────────────────────────────────────────
  { match: /daily allowance exhausted|tx_index exceeds daily limit/, code: "sponsor_daily_limit" },
  { match: /No active subscription for this user/, code: "sponsor_not_subscribed" },
  {
    match: /call not whitelisted|invalid policy merkle proof|class witness does not derive/,
    code: "sponsor_policy_mismatch",
  },
  { match: /Gas settings exceed whitelist max_fee/, code: "sponsor_fee_cap" },
  { match: /invalid authorization day/, code: "clock_skew" },
  { match: /quote expired|quote ttl too large/, code: "sponsor_quote_stale" },
  {
    match: /invalid NameClaim signature|invalid L2 binding signature/,
    code: "sponsor_claim_stale",
  },
  { match: /No ClaimFPC on this network/, code: "sponsor_unavailable" },
  { match: /sponsored TEE batch would need/, code: "sponsor_batch_too_large" },

  // ── TEE / enclave (oxide FleetSigner) ────────────────────────────────────────────────────────
  { match: /failed after \d+ attempts against the fleet/, code: "enclave_unreachable" },
  {
    match: /not registered in portal|PCR0 not approved|attestation does not match/,
    code: "tee_attestation",
  },

  // ── Deployment / registry ────────────────────────────────────────────────────────────────────
  { match: /Failed to fetch registry/, code: "registry_unreachable" },
  {
    match:
      /No address found for contract|Could not get contract address for contract|Could not get contract class or artifact hash|Identity registry not available/,
    code: "contract_missing",
  },
  { match: /no L2 block/, code: "node_unreachable" },

  // ── Funds in flight ──────────────────────────────────────────────────────────────────────────
  { match: /No L1->L2 membership witness/, code: "deposit_settling" },
  { match: /no resolveDepositSpendMetadata was supplied/, code: "deposit_unredeemed" },
  { match: /no free paylink nonce for day/, code: "create_daily_cap" },
  // "submitted but persist failed" (SubmittedPendingRecordPersistError): the tx IS on chain —
  // same guidance as a missing receipt, check activity before retrying.
  { match: /returned no tx hash|submitted but pending-record persist failed/, code: "tx_no_receipt" },

  // ── Email links: Google sign-in ──────────────────────────────────────────────────────────────
  { match: /popup was blocked/, code: "popup_blocked" },
  { match: /sign-in timed out/, code: "signin_timeout" },
  { match: /state mismatch/, code: "signin_state_mismatch" },
  { match: /Google sign-in is not configured/, code: "email_claim_unsupported" },
  { match: /Google sign-in failed/, code: "signin_failed" },
  { match: /email_verified is not true/, code: "email_unverified" },

  // ── Email links: proof ───────────────────────────────────────────────────────────────────────
  { match: /does not match the email this link is locked to/, code: "email_mismatch" },
  { match: /zkJWT proof is bound to/, code: "proof_wrong_account" },
  { match: /stale zkJWT proof/, code: "proof_stale" },
  {
    match:
      /vkey must have|proof must have|public_inputs must have|public inputs[,;] expected|zkJWT proof too short/,
    code: "proof_stale_format",
  },
  { match: /malformed ciphertext envelope/, code: "proof_cache_corrupt" },
  { match: /Public key not found for jwt/, code: "jwk_unavailable" },
  { match: /invalid jwk/, code: "jwk_rotated" },
  { match: /invalid aud/, code: "aud_not_allowed" },
  { match: /registry paused/, code: "email_claims_paused" },
  { match: /invalid jwt/, code: "jwt_malformed" },

  // ── Browser environment ──────────────────────────────────────────────────────────────────────
  // Before the network catch-all: a stale-deploy chunk 404 needs a RELOAD, not a retry.
  {
    match: /dynamically imported module|Importing a module script failed/,
    code: "chunk_load_failed",
  },
  { match: /QuotaExceededError|exceeded the quota/, code: "storage_full" },

  // ── Catch-alls: last, so the rules above win ─────────────────────────────────────────────────
  {
    match: /memory access out of bounds|[Oo]ut of memory|unreachable executed|RuntimeError|WebAssembly/,
    code: "proving_failed",
  },
  { match: /Failed to fetch|NetworkError|fetch failed|ERR_NETWORK|Load failed/, code: "network" },
]

interface Presentation {
  copy: string
  /** Offer Copy + Report — for failures the user cannot act on themselves. */
  report?: true
}

/** Exported for the exhaustiveness test; the Record type is what keeps it complete. */
export const PAYLINK_PRESENTATION: Record<MappedCode, Presentation> = {
  wallet_locked: { copy: "Your wallet is locked. Sign in with your passkey, then try again." },
  wallet_not_ready: { copy: "The wallet is still connecting — try again in a moment." },
  passkey_missing: {
    copy: "This browser has no passkey for your wallet. Sign in again to set one up.",
  },
  passkey_no_key_material: {
    copy:
      "Your passkey didn't return the key material needed to unlock this wallet. " +
      "Use a PRF-capable provider (iCloud Keychain, Google Password Manager, a hardware key).",
  },
  passkey_declined: { copy: "The passkey prompt was closed before it finished. Try again when you're ready." },
  account_not_local: {
    copy: "This browser doesn't have your account set up yet. Sign in again, then retry.",
  },

  link_malformed: {
    copy: "This link is malformed or incomplete — check that the full URL was copied.",
  },
  link_tampered: {
    copy: "This link's contents don't match each other — it may have been altered in transit.",
  },
  link_note_mismatch: {
    copy: "This link doesn't match the escrow it points at, so the funds can't be released.",
    report: true,
  },
  link_already_spent: { copy: "These funds have already been claimed." },
  link_legacy: {
    copy: "This link was created by an older version of the app — claim it in the zk.money app.",
  },

  link_expired: { copy: "This link's claim window has closed. The sender can reclaim the funds." },
  reclaim_too_early: {
    copy: "This link hasn't expired yet — you can only reclaim it once the claim window closes.",
  },
  reclaim_not_sender: { copy: "Only the account that created this link can reclaim it." },

  sponsor_daily_limit: { copy: "You've used up today's free transactions. Try again later." },
  sponsor_not_subscribed: {
    copy: "Your account isn't enrolled for free transactions yet. Reopen the wallet to finish setup, then retry.",
  },
  sponsor_policy_mismatch: {
    copy: "This version of the app can't be sponsored on this network. Reload to pick up the latest deployment.",
    report: true,
  },
  sponsor_fee_cap: {
    copy: "Network fees are above the sponsorship cap right now — try again shortly.",
  },
  clock_skew: { copy: "Your device's date and time look wrong. Fix them, then try again." },
  sponsor_quote_stale: { copy: "That took too long to confirm — try again." },
  sponsor_claim_stale: {
    copy: "Your account registration is out of date. Sign in again, then retry.",
    report: true,
  },
  sponsor_unavailable: {
    copy: "Sponsored transactions aren't available on this network right now.",
    report: true,
  },
  sponsor_batch_too_large: {
    copy: "This transaction needs more steps than can be sponsored at once.",
    report: true,
  },

  enclave_unreachable: {
    copy: "The signing service can't be reached right now — try again shortly.",
  },
  tee_attestation: {
    copy: "The signing service failed its security check, so nothing was signed. Try again later.",
    report: true,
  },

  registry_unreachable: {
    copy: "Can't reach the network registry. Check your connection and try again.",
  },
  contract_missing: { copy: "This network is missing a contract this flow needs.", report: true },
  node_unreachable: { copy: "Can't reach the network right now — try again in a moment." },

  deposit_settling: { copy: "A recent deposit hasn't finished settling. Try again in a minute." },
  deposit_unredeemed: {
    copy: "An unclaimed deposit is blocking this transaction. Open the wallet home to sweep it, then retry.",
    report: true,
  },
  create_daily_cap: { copy: "You've created the maximum number of links for today." },
  tx_no_receipt: {
    copy: "The transaction went out but confirming it locally failed. Check your activity before retrying.",
    report: true,
  },

  popup_blocked: {
    copy: "Your browser blocked the Google sign-in popup. Allow popups for this site, then try again.",
  },
  signin_timeout: { copy: "Google sign-in timed out — try again." },
  signin_state_mismatch: {
    copy: "Google sign-in couldn't be verified. Start over and sign in once, in one tab.",
  },
  email_claim_unsupported: {
    copy: "This site can't claim email-locked links. Claim it in the zk.money app instead.",
  },
  signin_failed: { copy: "Google sign-in didn't complete." },
  email_unverified: {
    copy: "Google hasn't verified this email address, so it can't be used to claim this link.",
  },

  email_mismatch: {
    copy: "The Google account you signed in with isn't the email this link is locked to.",
  },
  proof_wrong_account: {
    copy: "That saved proof belongs to a different account. Sign in with Google again.",
  },
  proof_stale: { copy: "Your Google sign-in expired before the claim landed. Sign in again." },
  proof_stale_format: {
    copy: "Your saved email proof is from an older version of the app. Sign in with Google again.",
  },
  proof_cache_corrupt: {
    copy: "Your saved sign-in data couldn't be read. Sign in with Google again.",
  },
  jwk_unavailable: { copy: "Couldn't verify Google's signing key. Try again in a few minutes." },
  jwk_rotated: {
    copy: "Google just rotated its signing keys and this network hasn't caught up. Try again in a few minutes.",
  },
  aud_not_allowed: {
    copy: "This app isn't authorized for email claims on this network.",
    report: true,
  },
  email_claims_paused: { copy: "Email-locked claims are temporarily disabled on this network." },
  jwt_malformed: {
    copy: "Google returned a sign-in token this app couldn't read. Try again.",
    report: true,
  },

  chunk_load_failed: { copy: "Part of the app failed to load — reload the page and try again." },
  storage_full: {
    copy: "Your browser's storage for this site is full. Free up site storage, then try again.",
  },
  proving_failed: {
    copy: "Proving failed in this browser — it can run out of memory on smaller devices. Try again, or claim in the zk.money app.",
    report: true,
  },
  network: { copy: "A network request failed. Check your connection and try again." },
}

const TITLES: Record<PaylinkFlow, string> = {
  create: "Couldn't create the link",
  claim: "Couldn't claim this link",
  reclaim: "Couldn't reclaim the funds",
  status: "Couldn't check this link",
  signin: "Couldn't sign in",
}

const UNEXPECTED_COPY = "Something unexpected went wrong. Try again, or send a report so we can look into it."

/** Raw message from any thrown value, including non-Errors. */
function messageOf(raw: unknown): string {
  return raw instanceof Error ? raw.message : String(raw)
}

/** Messages from the value and its `cause` chain, joined for matching — SDK layers wrap with
 *  `cause`, and the outer message alone may carry none of the signal. */
function matchTextOf(raw: unknown): string {
  const parts: string[] = []
  let current: unknown = raw
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth++) {
    parts.push(messageOf(current))
    current = current instanceof Error ? current.cause : undefined
  }
  return parts.join("\n")
}

/** Classify a thrown value into a normalized paylink failure. */
export function normalizePaylinkFailure(cause: unknown, flow: PaylinkFlow): PaylinkFailure {
  // The wallet's cancel pipeline signals aborts via `.name === "AbortError"` (message is the
  // same literal) — a user action, matched on the stable name rather than by rule.
  if (cause instanceof Error && cause.name === "AbortError") {
    return { kind: "cancelled", code: "user_cancelled", cause }
  }
  const text = matchTextOf(cause)
  for (const rule of RULES) {
    if (rule.flows && !rule.flows.includes(flow)) continue
    if (!rule.match.test(text)) continue
    if (rule.code === "signin_cancelled" || rule.code === "user_cancelled") {
      return { kind: "cancelled", code: rule.code, cause }
    }
    return { kind: "expected", code: rule.code, cause }
  }
  return { kind: "unexpected", code: "unknown", cause }
}

/** Presentation for a normalized failure. */
export function presentationFor(failure: PaylinkFailure): Presentation {
  if (failure.kind === "cancelled") return { copy: "" }
  if (failure.kind === "unexpected") return { copy: UNEXPECTED_COPY, report: true }
  return PAYLINK_PRESENTATION[failure.code]
}

/**
 * Render a normalized failure and record it. Cancellations surface nothing and emit nothing —
 * a user closing a popup is neither a failure nor a report. `action` is the analytics/report tag
 * (e.g. "paylink:claim").
 */
export function presentPaylinkFailure(
  failure: PaylinkFailure,
  flow: PaylinkFlow,
  action: string,
): void {
  if (failure.kind === "cancelled") return
  fireEvent("action_failed", { action, code: failure.code })
  const { copy, report } = presentationFor(failure)
  if (report) {
    // Reportable path: raw cause stays reachable behind Copy/Report, never as primary copy.
    showReportableError(failure.cause, action, { title: TITLES[flow], message: copy })
    return
  }
  showErrorModal({
    title: TITLES[flow],
    message: copy,
    // Keeps the underlying string reachable for support without leading with it. Truncated: a
    // failed PXE simulation appends a multi-KB context dump to the message.
    detail: messageOf(failure.cause).slice(0, 600),
    context: action,
  })
}

/** The single call every paylink catch block makes. */
export function showPaylinkError(raw: unknown, flow: PaylinkFlow, action: string): void {
  presentPaylinkFailure(normalizePaylinkFailure(raw, flow), flow, action)
}
