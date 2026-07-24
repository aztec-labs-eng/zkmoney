import { requireNativeViewManager } from "expo-modules-core"
import React from "react"
import { Platform, View, type ViewProps } from "react-native"

// ─── Types ───────────────────────────────────────────────────────────────────

export type HomeTransactionKind =
  | "received"
  | "sent"
  | "deposit"
  | "withdraw"
  | "incomingRequest"
  | "outgoingRequest"
  | "outgoingLink"

export type HomeTransactionAvatarType =
  | "brandGradient"
  | "brandGradientIcon"
  | "image"
  | "contact"
  /** Brand-gradient circle + chain-link glyph — paylink rows. */
  | "linkGlyph"
  /** Brand-gradient circle + wallet glyph — bridge deposit/withdraw rows. */
  | "walletGlyph"

export interface NativeHomeTransactionAvatar {
  type: HomeTransactionAvatarType
  /** SF Symbol name when type is `brandGradientIcon`; asset name when type
   *  is `image`; contact display name (used to derive the initial) when
   *  type is `contact`. */
  name?: string
  /** Gradient colours for `type === "contact"`. Top-leading → bottom-trailing.
   *  Ignored for other avatar types. */
  colorHex?: [string, string]
}

export interface NativeTransactionRowActionDTO {
  id: string
  title: string
  style: "neutral" | "gradient"
  /** Optional leading glyph on the button — only "share" today. */
  icon?: "share"
}

export interface NativeHomeTransactionDTO {
  id: string
  counterparty: string
  timestampMs: number
  amountFormatted: string
  kind: HomeTransactionKind
  pending?: boolean
  phaseLabel?: string
  counterpartyBadge?: string
  avatar?: NativeHomeTransactionAvatar
  /** Row action buttons (payment requests, pending sent-paylinks). Tapping one
   *  fires `onTransactionAction` with this row's `id` + the action's `id`. */
  actions?: NativeTransactionRowActionDTO[]
  /**
   * race-leg classification of this row. `'send'` (default) for the
   * original tx, `'cancel'` for the cancel race leg persisted alongside it.
   */
  legKind?: "send" | "cancel"
  /**
   * original-flow kind sourced from `tx.kind`. Drives
   * kind-aware copy in SwiftUI surfaces (CancelConfirmSheet,
   * TxRaceTerminalPill, eligibilityMicrocopy). Distinct from `legKind`,
   * which encodes original-vs-replacement-leg, not flow.
   */
  flowKind?: "send" | "withdraw" | "paylink-create"
  /**
   * whether the row should expose the Cancel affordance. Computed in the
   * activity feed React component from `submittedAt + CANCEL_VISIBLE_THRESHOLD_MS`,
   * the row's terminal status, and the wallet's `IPendingTxStore` (TTL-evicted
   * records hide the affordance).
   */
  canShowCancel?: boolean
  /**
   * Async-send: the row's `queueId` (synth row at Confirm tap, lives
   * until terminal). Used by the activity-tab mount gate to keep the detail
   * sheet open for pre-submit synth rows whose `txHash` is still empty —
   * `pendingTxHashes` cannot match `""`, so we gate on `queueId` instead.
   * Stable across the synth → real-hash patch transition.
   */
  queueId?: string
  /**
   * the wallet operation id minted at Confirm tap. Used
   * by `useActivityRowRemediation` and the cross-store cancel router for
   * routing post-submit cancel attempts.
   */
  operationId?: string
  /**
   * row's most recent `detailedStatus`. Drives the
   * high-level pill on the detail sheet; also drives whether the row is
   * eligible for pre-submit Cancel routing.
   */
  detailedStatus?: string
  /**
   * pre-derived high-level pill. Forwarded onto the
   * detail DTO as-is; layered with race-terminal state in
   * `TxDetailWithRemediation`.
   */
  highLevelStatus?: "pending" | "successful" | "failed" | "cancelled" | "replaced"
  /**
   * Real on-chain `txHash` for the row, distinct from `id` (which is the
   * overloaded display key `txHash || queueId || timestamp`). Used by
   * `TxDetailWithRemediation` to thread the live real hash into the
   * cancel router's post-submit branch — `id` would resolve to `queueId`
   * during the brief MINING-pre-`patchTxHashForQueue` window, which the
   * `pendingTxStore.get` lookup wouldn't match.
   */
  txHash?: string
  /**
   * Populated for `kind === "outgoingLink"` rows. Carries the data the
   * SwiftUI share sheet needs (claim URL + flavor-derived claim method +
   * claim/refund status). Absent for legacy rows persisted before the
   * paylink-from-history feature shipped — those fall back to the
   * generic transfer detail layout.
   */
  paylink?: NativeSendFundsLinkSuccessDetail
}

export type ActivityFilter = "received" | "sent" | "requests" | "links" | "pending"

// ─── NativeHomeView ──────────────────────────────────────────────────────────

export interface NativeHomeViewProps extends ViewProps {
  userName: string
  userHandle: string
  balanceAmount: string
  userHasFunded: boolean
  hasUnviewedStory: boolean
  hasUnreadNotifications?: boolean
  showInviteCard?: boolean
  balanceError?: string | null
  /** JSON-encoded `NativeHomeTransactionDTO[]`. */
  transactions: string
  /** JSON-encoded `NativeHomeTransactionDTO[]`. */
  pendingTransactions?: string
  onScanTap?: () => void
  onNotificationTap?: () => void
  onAvatarTap?: () => void
  onDepositTap?: () => void
  onSendTap?: () => void
  onReceiveTap?: () => void
  onInviteTap?: () => void
  onInviteDismiss?: () => void
  onBalanceErrorClose?: () => void
  onBalanceErrorReport?: () => void
  onTransactionTap?: (event: { nativeEvent: { id: string } }) => void
  onTransactionAction?: (event: { nativeEvent: { id: string; actionId: string } }) => void
  onSeeAllTap?: () => void
  /**
   * Drives the balance-text shimmer + pull-to-refresh "already loading"
   * guard. Set to `true` while *any* balance reload is in flight
   * (cold-start, pull-to-refresh, background) and `false` once every
   * concurrent load settles.
   */
  isRefreshing?: boolean
  /**
   * True only while the pull-to-refresh handler runs (no cold-start or
   * background loads). Shows the spinner overlay below the top bar.
   */
  isPullRefreshing?: boolean
  /**
   * True only during the cold-start window — before the first balance
   * fetch has settled. Tells the native side to swap the amount text
   * for a blurred fixed-size placeholder so we don't flash a misleading
   * "$0.00" while we don't yet know the real number. Set back to
   * `false` once the first fetch resolves (success OR failure).
   */
  isInitialLoad?: boolean
  /** Fires when the user pulls the home scroll view past the threshold. */
  onRefresh?: () => void
  /** JSON `{id, tag, timestampMs, amountFormatted, avatarColorHex}` for the newest pending
   *  incoming payment request, or null/undefined to hide the card (frame 7645-4203). */
  latestRequest?: string | null
  onRequestCardAction?: (event: { nativeEvent: { id: string; action: "send" | "decline" } }) => void
  /** Migration banner variant; "" (or omitted) hides the card. */
  migrationBanner?: "" | "upgrade-available" | "unknown-retry" | "address-pending"
  onMigrationBannerTap?: () => void
}

// ─── NativeAddFundsSheetView ─────────────────────────────────────────────────

export interface NativeAddFundsSheetViewProps extends ViewProps {
  visible: boolean
  onDismiss?: () => void
  /// "From a zk.money user" → contacts/request flow.
  onSelectZkUser?: () => void
  /// "From an Ethereum address" → onchain deposit flow.
  onConnectWalletTap?: () => void
  /// "Via payment link" → paylink-create flow.
  onSelectPaymentLink?: () => void
}

// ─── NativeOnchainWithdrawView ────────────────────────────────────────────────

export type NativeOnchainWithdrawProvenance = "deposit-attested" | "saved-recipient"

export interface NativeOnchainWithdrawRecentWallet {
  id: string
  address: string
  /** L1 wallet provider slug (e.g. "rainbow", "manual", "unknown") — the row's edit identity. */
  provider: string
  alias?: string
  imageUrl?: string
  provenance?: NativeOnchainWithdrawProvenance
}

export interface NativeOnchainWithdrawViewProps extends ViewProps {
  visible: boolean
  /** JSON-encoded `NativeOnchainWithdrawRecentWallet[]`. */
  recentWallets: string
  balance?: string
  balanceRaw?: number
  tokenSymbol?: string
  etaText?: string
  /**
   * Landing mode: "recent" (the picker, default) or "form" (the
   * address form). "form" is used by the chat-bubble Withdraw
   * entry (with `prefillAddress`) and the connect-mobile-wallet entry (with
   * `prefillAlias` = the wallet name + empty `prefillAddress`).
   */
  startMode?: "recent" | "form"
  /** Prefill applied when landing in `.form` (`startMode === "form"`). */
  prefillAddress?: string
  prefillAlias?: string
  prefillProvenance?: NativeOnchainWithdrawProvenance
  onBack?: () => void
  /** (address, alias/walletName, provenance) — amount is collected on the next screen. */
  onSubmit?: (event: {
    nativeEvent: {
      address: string
      alias: string
      provenance: NativeOnchainWithdrawProvenance
    }
  }) => void
  /**
   * Save on the per-row "Edit wallet" form. `originalAddress` + `provider`
   * identify the saved contact being rewritten; `address` + `alias` carry the
   * new values.
   */
  onEditWallet?: (event: {
    nativeEvent: {
      originalAddress: string
      provider: string
      provenance: NativeOnchainWithdrawProvenance
      address: string
      alias: string
    }
  }) => void
  /**
   * Confirm on the per-row "Remove wallet?" sheet. `address` + `provider`
   * identify the saved contact being removed.
   */
  onDeleteWallet?: (event: {
    nativeEvent: {
      address: string
      provider: string
    }
  }) => void
  /** "Connect your mobile wallet" card tap → opens the wallet picker. */
  onConnectWallet?: () => void
}

// ─── NativeWithdrawFundsView ─────────────────────────────────────────────────

export interface NativeWithdrawFundsViewProps extends ViewProps {
  visible: boolean
  /** Destination L1 address (checksum-preserved). Always shown truncated beside alias. */
  recipientAddress: string
  /** Optional user-provided label; when empty the truncated address is used as the display label. */
  recipientAlias?: string
  /** "deposit-attested" (verified by a prior deposit) vs "saved-recipient" (user-pasted). */
  recipientProvenance?: "deposit-attested" | "saved-recipient"
  step: "amount" | "confirm" | "sending" | "detail" | "success" | "failed"
  amount: string
  balance?: string
  balanceRaw?: number
  tokenSymbol?: string
  etaText?: string
  errorMessage?: string
  l1TxHash?: string
  currentUserName?: string
  currentUserHandle?: string
  /**
   * True while a native passkey/WebAuthn modal is up during the `sending`
   * step. The SwiftUI view freezes its fixed 40s "Cancel (Ns)" countdown while
   * set, so the user-paced manual signature isn't counted against the estimate.
   * Mirrors the paylink proving sheet's `signing`.
   */
  signing?: boolean
  /** Sent-transfer detail status. */
  txStatus?: "pending" | "completed" | "failed"
  /** Best-effort pending ETA text ("3 minutes...") on the detail Status row. */
  statusRemaining?: string
  onBack?: () => void
  onAmountEntered?: (event: { nativeEvent: { amount: string } }) => void
  onConfirmTap?: () => void
  onDone?: () => void
  onRetry?: () => void
  /**
   * Explicit Cancel callback wired to the SwiftUI "Cancel (Ns)" CTA (a fixed
   * 40s proving-estimate countdown on the `sending` step) AND the pending
   * detail's "Cancel transaction" button. Fires `withdrawFlow.cancel()`
   * directly (off-chain abort if still pre-submit, else the "view in Activity"
   * pointer) — does NOT dismiss via `onBack`.
   */
  onRequestLocalCancel?: () => void
}

// ─── NativeNewPaymentView ────────────────────────────────────────────────────

export interface NativeNewPaymentViewProps extends ViewProps {
  visible: boolean
  /** When false, hide the leading back arrow. Defaults to true. Pass `false`
   *  when rendering as a tab root (Payments tab) so there's no dead back
   *  affordance. */
  showBack?: boolean
  /** `"send"` (default) or `"receive"`. Switches the nav title ("New payment"
   *  vs "Receive money") and the "other ways" cards. The contact picker is
   *  shared — Send and Receive are the same screen in a different frame. */
  variant?: "send" | "receive"
  contacts?: string
  onBack?: () => void
  onContactTap?: (event: { nativeEvent: NativeContactTapPayload }) => void
  /** Tap on the "Add @<tag> as a new contact" CTA in the no-local-match
   *  panel. The parent uses the already-resolved address (see
   *  `resolveStatus`) to write through ContactStorage — no re-RPC. */
  onAddContactTap?: (event: { nativeEvent: { tag: string } }) => void
  /** Fires (debounced ~350ms) when the user is typing a query that doesn't
   *  match any local contact. The parent should resolve the tag on-chain
   *  and reflect the outcome via `resolvedTag` + `resolveStatus`. */
  onResolveTagRequest?: (event: { nativeEvent: { tag: string } }) => void
  /** The tag the parent currently has resolution state for. The native side
   *  only trusts `resolveStatus` when this matches its current query. */
  resolvedTag?: string
  /** Result of `tagService.resolveL2` for `resolvedTag`. Anything outside
   *  this set is treated as "still resolving". */
  resolveStatus?: "resolving" | "found" | "not_found"
  /** True while the save step is in flight (after the user taps Add). */
  isSavingContact?: boolean
  /** Save-phase error caption (duplicate race, storage failure). Empty
   *  string clears it. */
  saveErrorMessage?: string
  onGoToContactsTap?: () => void
  onPaymentMethodTap?: (event: { nativeEvent: { id: string } }) => void
  onDepositTap?: () => void
}

// ─── NativeAddContactSheetView ───────────────────────────────────────────────

export interface NativeAddContactSheetViewProps extends ViewProps {
  visible: boolean
  /** Pre-fills the search field — used when the parent's "Add @theo as new
   *  contact" CTA pipes the typed query through. */
  initialTag?: string
  /** True while `tagService.resolveL2` is in flight on the TS side. The sheet
   *  disables the manual-add CTA and shows a spinner. */
  isResolving?: boolean
  /** Surfaced inside the manual-add CTA when the resolve fails. */
  errorMessage?: string
  /** JSON-encoded `ContactOption[]` — the user's saved contacts. */
  savedContacts?: string
  /** JSON-encoded `ContactOption[]` — pre-resolved sample/directory contacts
   *  the user can tap to add without going through TagService. */
  directoryContacts?: string
  onDismiss?: () => void
  /** User tapped a saved contact in the sheet. Same payload as
   *  `NativeNewPaymentView`'s `onContactTap` so the same handler wires. */
  onContactTap?: (event: { nativeEvent: NativeContactTapPayload }) => void
  /** User tapped a directory entry. Carries `id` (= bare tag), `name`, and
   *  `tag` (`@x.zk.money`). The TS side adds it to ContactStorage
   *  directly using the address from its directory map — no resolveL2. */
  onDirectoryTap?: (event: { nativeEvent: { id: string; name: string; tag: string } }) => void
  /** User tapped the manual-add CTA in the no-results state. Carries the
   *  typed query as `tag`; TS resolves via TagService.resolveL2. */
  onSubmit?: (event: { nativeEvent: { tag: string; name: string } }) => void
}

// ─── NativeContactsView ──────────────────────────────────────────────────────

export interface NativeContactsViewProps extends ViewProps {
  visible: boolean
  /** JSON-encoded `ContactOption[]` — same shape as NewPayment uses today. */
  contacts: string
  onBack?: () => void
  onContactTap?: (event: { nativeEvent: NativeContactTapPayload }) => void
  /** Tap on the "Add @<tag> as a new contact" CTA in the no-local-match
   *  panel. The parent uses the already-resolved address (see `resolveStatus`)
   *  to write through ContactStorage — no re-RPC. */
  onAddContactTap?: (event: { nativeEvent: { tag: string } }) => void
  /** Fires (debounced ~350ms) when the search query matches no local contact.
   *  The parent resolves the tag on-chain and reflects the outcome via
   *  `resolvedTag` + `resolveStatus`. Mirrors `NativeNewPaymentView`. */
  onResolveTagRequest?: (event: { nativeEvent: { tag: string } }) => void
  /** The tag the parent currently has resolution state for. The native side
   *  only trusts `resolveStatus` when this matches its current query. */
  resolvedTag?: string
  /** Result of the on-chain tag resolve for `resolvedTag`. Anything outside
   *  this set is treated as "still resolving". */
  resolveStatus?: "resolving" | "found" | "not_found"
  /** True while the save step is in flight (after the user taps Add). */
  isSavingContact?: boolean
  /** Save-phase error caption (duplicate race, storage failure). Empty string
   *  clears it. */
  saveErrorMessage?: string
  /** Top-right QR button → opens the shared "Share link to get paid" sheet. */
  onShowMyCode?: () => void
}

export interface NativeContactTapPayload {
  id: string
  name: string
  tag: string
  address?: string
  addressKind?: "aztec-l2" | "ethereum-l1"
}

// ─── NativeContactDetailView ────────────────────────────────────────────────

/**
 * Wire shape for one contact-chat row. Roles encode both direction and status:
 *   - "received-confirmed" / "received-pending" / "received-failed" / "received-cancelled" — incoming transfer from contact
 *   - "sent-confirmed" / "sent-pending" / "sent-failed" / "sent-cancelled"                  — outgoing transfer to contact
 *   - "request-out"                              — outgoing request you created (pending)
 *   - "request-in"                               — incoming request from contact
 *   - "request-declined"                         — your outgoing request the contact rejected
 *     (rendered as a strikethrough "Rejected" bubble; a fulfilled outgoing
 *     request instead renders as "received-confirmed")
 */
export interface NativeContactChatMessageDTO {
  id: string
  /** Date label used as the section separator, e.g. "03 February". */
  dateLabel: string
  /** Time label inside the bubble, e.g. "11:15" or "Pending". */
  timeLabel: string
  /** Pre-formatted signed amount, e.g. "+$25.23" / "-$23.57". */
  amount: string
  role:
    | "received-confirmed"
    | "received-pending"
    | "received-failed"
    | "received-cancelled"
    | "sent-confirmed"
    | "sent-pending"
    | "sent-failed"
    | "sent-cancelled"
    | "request-out"
    | "request-in"
    | "request-declined"
}

/** Identity shape for the contact rendered by ContactDetail / ContactAmountFlow. */
export interface NativeContactPayload {
  id: string
  name: string
  tag: string
  address?: string
  addressKind?: "aztec-l2" | "ethereum-l1"
  provenance?: NativeOnchainWithdrawProvenance
  /** Two hex colours for the gradient avatar (top-leading → bottom-trailing). */
  avatarColorHex: [string, string]
}

export interface NativeContactDetailViewProps extends ViewProps {
  visible: boolean
  /** JSON-encoded `NativeContactPayload`. */
  contact: string
  /** JSON-encoded `NativeContactChatMessageDTO[]`. Sorted oldest-first. */
  messages: string
  currentUserName: string
  currentUserHandle?: string
  currentUserAvatarColorHex?: [string, string]
  onBack?: () => void
  onSend?: () => void
  onRequest?: () => void
  onDeposit?: () => void
  onWithdraw?: () => void
  /** Fires when user confirms cancellation of an outgoing request from the bubble detail sheet. */
  onCancelRequest?: (event: { nativeEvent: { id: string } }) => void
  /** Fires when the user taps "Cancel payment" on a pending sent-transfer detail
   *  sheet. Carries the bubble id. React aborts the in-flight
   *  send via the existing off-chain cancel path. */
  onCancelPayment?: (event: { nativeEvent: { id: string } }) => void
  /** Fires when the user taps an incoming-request bubble. Carries the
   *  `RequestStorage` row id; React opens the RequestPay review sheet. */
  onIncomingRequestTap?: (event: { nativeEvent: { id: string } }) => void
  /** Fires when the user taps a bridge bubble (deposit/withdrawal) in a wallet-mode
   *  thread. Carries the underlying record id (depositAddress for deposits, l2TxHash
   *  or localId for withdrawals). React resolves it and presents `NativeTxDetailView`. */
  onBridgeTxTap?: (event: { nativeEvent: { id: string } }) => void
  /** Fires when the user confirms "Delete contact" in the profile sheet
   *  (the one opened by tapping the trailing avatar on the chat top bar).
   *  React removes the entry from `ContactStorage`, refreshes the contacts
   *  directory, and closes the chat back to the contacts list. */
  onDeleteContact?: () => void
  /** Fires when the user taps "See all N transactions" on the received-transfer
   *  detail sheet. React navigates to the Activity tab. */
  onSeeAllTransactions?: () => void
}

// ─── NativeContactAmountFlowView ────────────────────────────────────────────

export interface NativeContactAmountFlowViewProps extends ViewProps {
  visible: boolean
  /** "send" | "request" — drives the chip labels, CTA copy, and confirmation sheet variant. */
  mode: "send" | "request"
  /**
   * "amount" | "confirm" | "sending" | "handed-off" | "success" | "failed".
   * React-driven.
   * - "handed-off": wallet's `result.txHash` resolved
   *   (post-submit + post-persist). Modal dismisses; activity row tracks
   *   mining via the polling loop.
   */
  step: "amount" | "confirm" | "sending" | "handed-off" | "success" | "failed"
  /** JSON-encoded `NativeContactPayload`. */
  contact: string
  currentUserName: string
  currentUserHandle?: string
  currentUserAvatarColorHex?: [string, string]
  /** Used to render the "Balance: $X" line on the current-user card. */
  balance?: number
  /** True once the BOLD asset has loaded — distinguishes a genuine $0 balance from a still-loading one. */
  balanceLoaded?: boolean
  errorMessage?: string
  provingStage?: string
  provingElapsed?: number
  /**
   * True while the native passkey/WebAuthn modal is up. Freezes the send
   * `.sending` Cancel-button countdown (the manual signature is user-paced),
   * mirroring the paylink proving sheet. Send-only; ignored by request mode.
   */
  signing?: boolean
  /** Override the success-screen copy when needed (e.g. "Request sent!"). */
  successTitle?: string
  successSubtitle?: string
  /**
   * failure discriminator for the `.failed` SheetState.
   * - "generic" → "Try again" CTA (fires `onRetry`)
   * - "submitted-tracking-failed" → "View in Activity" CTA (fires `onViewActivity`)
   * - "cancel-failed" → "Retry cancel" CTA (fires `onRetryCancel`)
   */
  failureKind?: "generic" | "submitted-tracking-failed" | "cancel-failed"
  /**
   * parked-prove Send button state. When set, overrides the standard
   * Send / Try again CTA. Mirrors `usePaymentFlow.parkedSendButtonState`.
   */
  parkedSendButtonState?: {
    label: string
    disabled: boolean
    spinner: boolean
    failedReason?: string
  }
  onBack?: () => void
  /** User submitted the amount-entry CTA. Carries the entered amount as a string. */
  onAmountEntered?: (event: { nativeEvent: { amount: string } }) => void
  /** User tapped Confirm in the bottom sheet. */
  onConfirmTap?: () => void
  /** User dismissed the confirmation sheet without confirming (drag-down or X). */
  onCancelConfirm?: () => void
  /** Success countdown elapsed or user tapped Done. */
  onDone?: () => void
  /** User tapped "Try again" on the failed-step CTA (failureKind: "generic"). */
  onRetry?: () => void
  /**
   * User tapped Cancel during the in-flow `.sending` step. Calls
   * `wallet.requestLocalCancel()` (abort, not park).
   */
  onRequestLocalCancel?: () => void
  /**
   * user tapped "View in Activity" on the
   * submitted-tracking-failed failure UI. Dismiss modal + navigate to activity.
   */
  onViewActivity?: () => void
  /**
   * user tapped "Retry cancel" on the cancel-failed
   * failure UI. Re-runs `cancelPreSubmitByQueueId` for the captured queueId.
   */
  onRetryCancel?: () => void
}

// ─── NativeBootLoadingView ──────────────────────────────────────────────────

export interface NativeBootLoadingViewProps extends ViewProps {
  /** Empty for the idle/loading state. Non-empty renders the error block + Reset CTA. */
  errorMessage?: string
  /**
   * Human-readable current boot stage shown near the bottom alongside the
   * indeterminate progress bar (e.g. "Initializing wallet…", "Loading
   * account…"). Empty hides the bar+label. Ignored while `errorMessage` is
   * non-empty.
   */
  loadingStage?: string
  /**
   * Flip true to play the dismiss animation (background scales up, whole
   * view fades to zero opacity). `onDismissComplete` fires once the
   * animation finishes — the JS host should keep the view mounted until
   * then. Flipping back to false mid-animation is unsupported.
   */
  isDismissing?: boolean
  /**
   * Non-empty when the most recent Face ID / unlock attempt failed.
   * Renders a "Try again" block in place of the progress bar — tapping
   * fires `onRetryUnlock`. Ignored when `errorMessage` is non-empty.
   */
  unlockErrorMessage?: string
  onResetTap?: () => void
  onDismissComplete?: () => void
  onRetryUnlock?: () => void
}

// ─── NativeOnboardingV3WelcomeView ──────────────────────────────────────────

export type OnboardingV3Phase =
  | "idle"
  | "chooseAccount"
  | "introCreate"
  | "creatingAccount"
  | "preparingWallet"
  | "registeringTag"
  | "loggingIn"
  | "typeTag"
  | "noAccountFound"

/**
 * Which welcome screen to show. Selected (in future) by whether the user has a
 * usertag claimed from their X handle: claimed → "createAccount"; not claimed →
 * "waitlist".
 */
export type OnboardingV3WelcomeVariant = "createAccount" | "waitlist"

export interface NativeOnboardingV3WelcomeViewProps extends ViewProps {
  /** Welcome variant. Defaults to "createAccount". */
  variant?: OnboardingV3WelcomeVariant
  /**
   * Tag without leading `@`. No longer shown on the welcome screen itself;
   * surfaced in the create-account explainer ("Welcome @<usertag>") and the
   * progress sheet ("You're almost in @<usertag>").
   */
  usertag: string
  /**
   * Tag of the account being logged into, when known (a picked saved account
   * or a manually-typed tag). Shown on the "You're almost in" progress sheet
   * during `loggingIn`.
   */
  loginUsertag?: string
  /**
   * Usertags saved in the Keychain passkey-identity map, newest first.
   * Non-empty makes "Get started" open the log-in account picker instead of
   * the create-account explainer sheet.
   */
  savedUsertags?: string[]
  phase: OnboardingV3Phase
  errorMessage?: string
  /**
   * Drives the post-detect no-backup warning sheet. React sets this true when a
   * fresh create resolves to a security key (front-core's `onSecurityKeyDetected`)
   * BEFORE the on-chain deploy; the user's ack/decline resolves the gate.
   */
  showSecurityKeyWarning?: boolean
  /** Fired by "Get started" (createAccount variant) — React opens the picker (saved logins) or the explainer sheet. */
  onLetsGo?: () => void
  /** Fired by the explainer sheet's "Create account" button — starts passkey creation. */
  onCreateAccount?: () => void
  /** Fired by "Join waitlist" (waitlist variant) — React opens the external waitlist signup. */
  onJoinWaitlist?: () => void
  /** Fired by the waitlist variant's "I already have an account / Log in" link — opens the manual-tag entry sheet. */
  onLogIn?: () => void
  /** Fired when a saved-account row in the "Pick an account" sheet is tapped. */
  onSelectAccount?: (event: { nativeEvent: { usertag: string } }) => void
  /**
   * Fired by the picker's "Type @tag manually" row — opens the manual-entry
   * sheet for logging into an account that isn't in the saved list.
   */
  onTypeTagManually?: () => void
  /**
   * Fired by the manual-entry sheet's "Continue" button with the typed tag
   * (without the leading "@"). React looks up a passkey for it (stubbed for
   * now) and either logs in or shows the "No account found" sheet.
   */
  onSubmitTag?: (event: { nativeEvent: { tag: string } }) => void
  /** Fired by the "No account found" sheet's "Claim your tag" button — starts account creation. */
  onClaimTag?: () => void
  /**
   * Fired when the dimmed backdrop behind a dismissible sheet (account picker,
   * create-account explainer, manual-tag entry, or no-account-found) is tapped.
   */
  onDismissAccountPicker?: () => void
  /**
   * Fired by the picker's "Show passkeys" footer — the last-resort escape
   * hatch for credentials missing from the identity map (and therefore from
   * `savedUsertags`). React responds with an unconstrained passkey login, so
   * the iOS sheet lists every passkey registered to the app.
   */
  onShowAllPasskeys?: () => void
  /** Fired when the user taps "I understand, continue" on the no-backup warning. */
  onSecurityKeyWarningAck?: () => void
  /** Fired when the user cancels/dismisses the no-backup warning (aborts the create). */
  onSecurityKeyWarningDecline?: () => void
}

// ─── NativeOnboardingV3TutorialView ─────────────────────────────────────────

export interface NativeOnboardingV3TutorialViewProps extends ViewProps {
  /** Tag without leading `@`; named on the first slide ("Anyone can send to @<usertag>.zk.money…"). */
  usertag: string
  /** Fired by "Let's go!" on the last slide. */
  onComplete?: () => void
}

// ─── NativeEditTagSheetView ─────────────────────────────────────────────────

export interface NativeEditTagSheetViewProps extends ViewProps {
  visible: boolean
  /** Tag without leading `@`. Pre-fills the input. */
  initialTag: string
  isSubmitting: boolean
  errorMessage: string
  onDismiss?: () => void
  onSubmit?: (event: { nativeEvent: { tag: string } }) => void
}

// ─── NativeAccountPrivacyView ───────────────────────────────────────────────

export type ZkPassportStateProp = "unverified" | "verified"
export type XAccountStateProp = "unlinked" | "linked"

export interface NativeAccountPrivacyViewProps extends ViewProps {
  visible: boolean
  tag?: string
  emailMasked?: string
  zkPassportState: ZkPassportStateProp
  xAccountState: XAccountStateProp
  xHandle?: string
  discoverable: boolean
  onBack?: () => void
  onEditAvatar?: () => void
  onEditTag?: () => void
  onEditEmail?: () => void
  onZkPassportTap?: () => void
  onLinkXAccount?: () => void
  onUnlinkXAccount?: () => void
  onDiscoverabilityToggle?: (event: { nativeEvent: { enabled: boolean } }) => void
}

// ─── NativeSecurityPrivacyView ──────────────────────────────────────────────

export type SecurityLevelProp = "low" | "medium" | "high"
export type SecurityItemKey = "passkey" | "email" | "biometrics" | "secret-key" | "signing-key"

export interface NativeSecurityPrivacyViewProps extends ViewProps {
  visible: boolean
  level: SecurityLevelProp
  /**
   * JSON-encoded array of `{ key, needsAttention, toggleable?, toggleValue? }`.
   * Passed as a string so the Expo Module Prop bridge can deserialize it once
   * on the Swift side without wrestling with heterogeneous dictionaries.
   */
  authenticationItems: string
  backupItems: string
  isRecovering: boolean
  recoveryStatus: string
  onBack?: () => void
  onItemTap?: (event: { nativeEvent: { key: SecurityItemKey } }) => void
  onBiometricsToggle?: (event: { nativeEvent: { enabled: boolean } }) => void
  onBackupAccountTap?: () => void
}

// ─── NativeProfileTabView ───────────────────────────────────────────────────

export type ProfileOpenExternalUrlKind =
  | "twitter"
  | "app-store"
  | "support"
  | "report-bug"
  | "suggest-feature"
  | "about"

export interface NativeProfileTabViewProps extends ViewProps {
  visible: boolean
  /** Tag without leading `@`. Empty string / undefined renders the "Claim your @tag" CTA. */
  tag?: string
  referralEnabled: boolean
  referralAmountLabel: string
  referralPerInviteLabel: string
  notificationsEnabled: boolean
  appVersion: string
  securityHasIssues: boolean
  /** Pops the Profile stack screen (back chevron in the nav bar). */
  onBack?: () => void
  onShowTagQR?: () => void
  onReferralTap?: () => void
  onAccountPrivacyTap?: () => void
  onSecurityPrivacyTap?: () => void
  onSecretKeyTap?: () => void
  onNotificationsToggle?: (event: { nativeEvent: { enabled: boolean } }) => void
  onOpenExternalUrl?: (event: { nativeEvent: { kind: ProfileOpenExternalUrlKind } }) => void
  /** Replays the onboarding tutorial slides. */
  onShowOnboardingTap?: () => void
  onResetTap?: () => void
  /** Full reset: the reset wipe plus the passkey identity map (user-tag map). */
  onFullResetTap?: () => void
}

// ─── NativeSendFundsLinkView ────────────────────────────────────────────────

/**
 * Paylink-success detail bundle, populated by TS after `createDirectPaylink`
 * / `createEmailPaylink` resolves. Consumed by the redesigned `success` step
 * (the `ActivityTransactionDetailSheet` shown on top of the SendFundsLink
 * overlay). The Swift bridge maps these fields onto a `PaylinkSuccessDetail`
 * struct; defaults to empty strings when omitted.
 */
export interface NativeSendFundsLinkSuccessDetail {
  claimURL: string
  claimURLSuffix: string
  claimMethod: string
  claimableBy: string
  /** Face amount of the link, e.g. "$25.00" (shown in the result Amount row). */
  amountFormatted: string
  /** Optional note; empty string hides the Note row. */
  note: string
  counterparty: string
  createdOn: string
  /** Short expiry duration for the details row, e.g. "7 days". */
  expiryDuration: string
  expirationStatus: string
  /**
   * Coarse claim-lifecycle state for the status pill on the activity row + detail
   * sheet. Derived from persisted fields + the local clock (independent of any
   * RPC), so it renders correctly offline.
   */
  paylinkStatus?: "awaitingClaim" | "claimed" | "refunded" | "migrated" | "expired"
  /**
   * Creator-side refund eligibility, computed synchronously from cheap row
   * fields. When `true`, the detail sheet shows an enabled "Reclaim funds" CTA.
   * Only meaningful for paylink-create rows shown in activity history.
   */
  refundEligible?: boolean
  /** CTA label when `refundEligible` is true (= "Reclaim funds"). */
  refundLabel?: string
  /** Human copy shown on the disabled CTA when `refundEligible` is false. */
  refundDisabledReason?: string
}

export interface NativeSendFundsLinkViewProps extends ViewProps {
  visible: boolean
  /**
   * `intro` (default first show) → `amount` → `sending` → `success`.
   * `share` is the legacy step kept for backward compatibility; it is no
   * longer entered on the happy path.
   * `refunding` is the state for the post-mine refund
   * flow — entered after the user taps "Cancel paylink" on the success
   * sheet (which triggers a refund); the modal sits in `refunding` during
   * the refund prove (with its own Cancel button).
   * `refund-confirm` is the from-history refund's confirmation sheet shown
   * before the prove (driven by the shared `RefundFlowProvider`); Confirm
   * fires `onConfirmRefund`, close fires `onBack`.
   */
  step: "intro" | "amount" | "sending" | "success" | "share" | "refunding" | "refund-confirm"
  amount: string
  provingStage: string
  provingElapsed: number
  /**
   * True while a native passkey/WebAuthn signing modal is up. The native
   * proving sheet freezes its fixed "Cancel (Ns)" countdown while set, so the
   * user-paced manual signature isn't counted against the estimate.
   */
  signing?: boolean
  paylinkUrl: string
  createdTimestamp: string
  errorMessage: string
  /** Sender's display name, shown on the `amount` step's From card. */
  senderName?: string
  /** Sender's handle (with `@` prefix), shown on the `amount` step's From card. */
  senderHandle?: string
  /** Sender's USD-equivalent balance, shown on the `amount` step's From card. */
  balance?: number
  /** The user's pay-to identity, e.g. "honktheg00se.zk.money" — shown in the create form's "Your address" row. */
  userAddress?: string
  /**
   * Populated when proving completes successfully. The `success` step renders
   * the result screen using these values. Set this **before** flipping `step`
   * to `"success"`.
   */
  successDetail?: NativeSendFundsLinkSuccessDetail
  /**
   * Dev-only: offer the short-window "test" expiry option in the picker. Set
   * from `__DEV__` at the RN layer; absent/false in release. Selecting it sends
   * `expirationDays === 0` (the sentinel) through `onSendTap`, which the RN
   * handler maps to a short `expirySecondsOverride` under its own `__DEV__` gate.
   */
  showTestExpiryOption?: boolean
  onBack?: () => void
  onSendTap?: (event: {
    nativeEvent: {
      amount: string
      note: string
      expirationDays: number
      protectionEnabled: boolean
      validationType: string
      validationValue: string
    }
  }) => void
  onCopyLink?: () => void
  onShareLink?: () => void
  onCancelPaylink?: () => void
  /**
   * fired by the Cancel button rendered during the
   * `refunding` step. Wires through to the second `useInFlowCancel` mount
   * in `SendFundsLinkNative.tsx` (kind: `"paylink-refund"`).
   */
  onRefundCancel?: () => void
  /**
   * Fired by the "Reclaim funds" button on the `refund-confirm` sheet. Routes
   * to `RefundFlowProvider.confirmRefund`, which runs the SDK dispatch.
   */
  onConfirmRefund?: () => void
  onDone?: () => void
}

// ─── NativeClaimPaylinkView ──────────────────────────────────────────────────

export interface NativeClaimPaylinkViewProps extends ViewProps {
  visible: boolean
  step: "input" | "confirm" | "claiming" | "cleaning-up" | "success" | "error"
  parsedAmount: string
  parsedType: string
  provingStage: string
  provingElapsed: number
  /**
   * True while a native passkey/WebAuthn signing modal is up during the claim
   * prove. The inline "Accept" button's fixed "40s" countdown freezes while
   * set, so the user-paced manual signature isn't counted against the estimate
   * (mirrors the send flow's proving sheet).
   */
  signing?: boolean
  errorMessage: string
  hasCachedProof: boolean
  cachedEmail: string
  /**
   * Best-effort sender label shown in the confirm sheet's "Sent from" card.
   * A cold deeplink can't resolve the real sender, so this is "Someone" by
   * default; a future claim-from-contact-chat path can pass the real `@tag`.
   */
  counterparty: string
  onBack?: () => void
  onUrlPasted?: (event: { nativeEvent: { url: string } }) => void
  onClaimDirect?: () => void
  onClaimCached?: () => void
  onClaimWithApple?: () => void
  onClaimWithGoogle?: () => void
  /**
   * Fired by the Cancel button rendered during the
   * `claiming` step. Wires through to ClaimPaylinkNative.tsx's
   * `handleCancelClaim` (same body as the ids-first branch of `handleBack`).
   * Parity with `onRefundCancel` on the send-funds-link view.
   */
  onCancelClaim?: () => void
  onDone?: () => void
  onRetry?: () => void
}

// ─── NativeActivityView ─────────────────────────────────────────────────────

export interface NativeActivityViewProps extends ViewProps {
  /** JSON-encoded `NativeHomeTransactionDTO[]`. */
  transactions: string
  /** `null` this PR — recovery card is stubbed until the front-core primitive lands. */
  activeFilter?: ActivityFilter | null
  /** `false` hides the top-nav back chevron (tab presentation). Defaults to `true`. */
  showsBackButton?: boolean
  /** Keeps the pull-to-refresh spinner visible while the JS reload runs. */
  isRefreshing?: boolean
  onBack?: () => void
  onFilterChange?: (event: { nativeEvent: { filter: ActivityFilter | null } }) => void
  onTransactionTap?: (event: { nativeEvent: { id: string } }) => void
  onTransactionAction?: (event: { nativeEvent: { id: string; actionId: string } }) => void
  onRecoveryTap?: () => void
  onRefresh?: () => void
}

// ─── NativeNotificationsView ────────────────────────────────────────────────

export interface NativeNotificationDTO {
  id: string
  title: string
  description: string
  timestampMs: number
  /** SF Symbol name used as the row's bubble icon. */
  systemIcon: string
  isUnread?: boolean
}

export interface NativeNotificationsViewProps extends ViewProps {
  visible: boolean
  /** JSON-encoded `NativeNotificationDTO[]`. */
  notifications: string
  onBack?: () => void
  onSettings?: () => void
  onMarkAsRead?: () => void
  onNotificationTap?: (event: { nativeEvent: { id: string } }) => void
}

// ─── NativeQRView ───────────────────────────────────────────────────────────

export interface NativeQRViewProps extends ViewProps {
  /**
   * Drives the bottom-sheet present/dismiss animation. The view stays mounted
   * and toggles this so both the entrance and exit animations play.
   */
  visible: boolean
  /** The QR payload — a full `https://<tag>.zk.money` URL. */
  payload: string
  /** Human-readable label shown under the QR (scheme stripped). */
  displayLabel?: string
  /** Fired after the dismiss animation completes (scrim tap / drag / hide). */
  onBack?: () => void
  onShare?: () => void
  onCopy?: () => void
  onScanResult?: (event: { nativeEvent: { payload: string } }) => void
}

// ─── NativeQRScannerView ────────────────────────────────────────────────────

export interface NativeQRScannerViewProps extends ViewProps {
  onClose?: () => void
  onScanResult?: (event: { nativeEvent: { payload: string } }) => void
}

// ─── NativeStoryView ────────────────────────────────────────────────────────

export interface NativeStoryViewProps extends ViewProps {
  /**
   * When false, the story timer pauses and resets. Driving this from the
   * React side (typically tied to the overlay's `visible` flag) lets the
   * timer pause across overlay show/hide without leaking.
   */
  isActive: boolean
  onExit?: () => void
  onComplete?: () => void
}

// ─── NativeTxDetailView ─────────────────────────────────────────────────────

export interface NativeTxDetailStateDTO {
  kind: "pending" | "completed" | "awaitingClaim" | "cancelled" | "replaced"
  progress?: number
  timeRemaining?: string
}

export interface NativeTxDetailStepDTO {
  label: string
  status: "done" | "active" | "upcoming"
  trailing?: string
}

/**
 * race-leg classification for an activity row. `'send'` is the original
 * tx; `'cancel'` is the cancel race leg persisted alongside it.
 */
export type NativeTxDetailLegKind = "send" | "cancel"

/**
 * cancel/speedup-leg sibling row attached to an `ActivityTxDetail`.
 * Rendered smaller and indented under the original.
 */
export interface NativeTxDetailLegDTO {
  id: string
  leg: NativeTxDetailLegKind
  state: NativeTxDetailStateDTO
}

export interface NativeTxDetailInfoRowDTO {
  label: string
  value: string
  opensExplorer?: boolean
}

export interface NativeTxDetailDTO {
  id: string
  kind: "deposit" | "withdrawal" | "transferSent" | "transferReceived" | "paylink"
  counterparty: string
  amountFormatted: string
  createdOn: string
  transactionId: string
  state: NativeTxDetailStateDTO
  steps?: NativeTxDetailStepDTO[]
  /**
   * race-leg classification of this row. Defaults to `'send'` on the
   * native side when omitted.
   */
  leg?: NativeTxDetailLegKind
  /**
   * original-flow kind. Drives kind-aware copy in
   * SwiftUI surfaces (CancelConfirmSheet, TxRaceTerminalPill,
   * eligibilityMicrocopy). Distinct from `leg`/`legKind`, which encode
   * original-vs-replacement-leg.
   */
  flowKind?: "send" | "withdraw" | "paylink-create"
  /**
   * whether to expose the Cancel affordance. Computed React-side from
   * `submittedAt + CANCEL_VISIBLE_THRESHOLD_MS`, the row's terminal status,
   * and the wallet's `IPendingTxStore` (TTL-evicted records hide the flag).
   */
  canShowCancel?: boolean
  /**
   * When true, the detail sheet auto-presents the cancel confirmation on
   * appear. Set when the sheet was opened via the card-level Cancel button
   * so the user lands straight on the confirm prompt. Fires once per open.
   */
  autoPresentCancel?: boolean
  /**
   * cancel-leg sibling rows to render under the original.
   */
  legs?: NativeTxDetailLegDTO[]
  /**
   * remediation state. Drives Cancel button visibility, in-flight
   * copy, and terminal pill rendering.
   */
  remediation?: NativeRowRemediationDTO
  /**
   * Async-send: forwarded from the home-row DTO so the detail sheet
   * mount gate and the cancel router can identify the synth row by queueId
   * even when `txHash === ""` (pre-submit).
   */
  queueId?: string
  /**
   * wallet operation id. Used by the row-remediation hook
   * and the cross-store cancel router for routing post-submit cancel attempts.
   */
  operationId?: string
  /**
   * high-level pill — `"pending" | "successful" |
   * "failed" | "cancelled" | "replaced"`. Optional for back-compat with
   * older rows that don't have one (the SwiftUI side falls back to its
   * existing `state.kind` mapping).
   */
  highLevelStatus?: "pending" | "successful" | "failed" | "cancelled" | "replaced"
  infoRows?: NativeTxDetailInfoRowDTO[]
  bottomAction?: "none" | "viewOnEtherscan" | "cancelReclaim"
  explorerUrl?: string
  /**
   * Drives the SwiftUI side to render `ActivityTransactionDetailSheet`
   * in paylink mode (same primitive `PaymentLinkSuccessStep` wraps
   * post-creation). Required when `kind === "paylink"`.
   */
  paylink?: NativeSendFundsLinkSuccessDetail
  /**
   * Counterparty contact identity attached to this row. Populated when
   * the row's counterparty resolves to a saved contact in
   * `ContactStorage`. When set, the SwiftUI detail sheet swaps the
   * up/down-arrow hero icon for a tappable contact-identity card
   * (avatar + caption); tapping fires `onShowContact` below — the React
   * handler closes the sheet and navigates to the contact's chat in the
   * payments tab. Omit for non-contact rows (deposits/withdrawals
   * without a matching saved wallet, paylink share, contact-less
   * transfers) and the legacy icon hero renders unchanged.
   */
  contact?: NativeTxContactPayload
  /**
   * Optional caption rendered below the hero avatar (overrides the
   * default per-kind label like "Sent" / "Received"). Used to render
   * the Figma's variant-aware phrasing ("Cypher Girls is requesting").
   * Only meaningful when `contact` is also set — the legacy icon hero
   * keeps its own label mapping.
   */
  heroSubtitleOverride?: string
}

/**
 * Contact identity payload attached to a `NativeTxDetailDTO`. Mirrors
 * `NativeContactPayload` in spirit but is kept independent so callers can
 * populate it from a row's counterparty lookup without coupling to the
 * contact-detail flow. Mapped Swift-side to `PaymentContact` via the
 * shared `ContactPayloadDTO` decoder.
 */
export interface NativeTxContactPayload {
  id: string
  name: string
  /** Display handle for the contact, e.g. `@alice.zk.money` (L2) or a
   *  truncated 0x address (L1). */
  tag: string
  /** L2 obsidion address or full L1 address — used by the React-side
   *  delete handler to call `ContactStorage.removeEntry`. */
  address?: string
  addressKind?: "aztec-l2" | "ethereum-l1"
  provenance?: NativeOnchainWithdrawProvenance
  /** Two hex colours for the gradient avatar (top-leading → bottom-trailing). */
  avatarColorHex: [string, string]
}

/**
 * Wire shape — mirrors the `useActivityRowRemediation` hook output.
 * All fields optional for partial states.
 */
export interface NativeRowRemediationDTO {
  /**
   * Replacement-leg in flight. Only `'cancel'` is meaningful — the wire
   * field never carries the original `'send'` leg, since `inFlight`
   * describes which replacement is racing the original.
   */
  inFlight?: "cancel" | null
  provingPhase?: "preparing" | "submitting" | "racing" | null
  terminal?: NativeRowTerminalDTO | null
  transitionalCopy?: string | null
  cancelFeeEstimate?: string
  originalStillPending?: boolean
  /**
   * Replacement-leg tx hash from the persisted cancel race record. When
   * present along with `terminal.state === 'minedAsReplacement'`, the
   * activity-row detail sheet renders an extra "Cancelled by Tx ID" row
   * referring to the cancel tx that won the race.
   */
  replacementTxHash?: string
  /**
   * Precise eligibility flag from `useActivityRowRemediation`. Distinct
   * from the coarse `canShowCancel` on the row level (which gates
   * VISIBILITY for continuous affordance). The eligibility microcopy
   * under the button gates on this so it doesn't promise an action
   * that's transiently unavailable (e.g. early MINING window before
   * `patchTxHashForQueue`, another prove in flight).
   */
  canCancel?: boolean
}

export interface NativeRowTerminalDTO {
  state:
    | "cancelledLocal"
    | "minedAsReplacement"
    | "minedAsOriginal"
    | "alreadyMinedSkip"
    | "bothFailed"
    | "submitError"
    | "stillPending"
  leg?: NativeTxDetailLegKind
  /**
   * original-flow kind passthrough so the SwiftUI
   * terminal pill renders flow-aware copy ("Withdrawal cancelled" vs
   * "Payment cancelled" etc.). Omit for legacy rows; SwiftUI defaults to
   * `'send'`.
   */
  flowKind?: "send" | "withdraw" | "paylink-create"
  /**
   * `submit-rejected-other` | `submit-rejected-duplicate-nullifier-unknown`
   * | `original-tx-expired` for `state === 'submitError'`.
   */
  reason?: string
  viewTxLink?: string
}

export interface NativeTxDetailViewProps extends ViewProps {
  /** JSON-encoded `NativeTxDetailDTO`, or empty string when no detail is selected. */
  detail: string
  onClose?: () => void
  /**
   * user confirmed Cancel in the disclosure sheet.
   * Forwarded to `useActivityRowRemediation.requestCancel`.
   */
  onRequestRowCancel?: () => void
  onOpenExplorer?: (event: { nativeEvent: { url: string } }) => void
  /**
   * Fires when the user taps Copy on the paylink share section. Only
   * meaningful when `detail.kind === "paylink"`.
   */
  onCopyLink?: () => void
  /**
   * Fires when the user taps Share on the paylink share section. Only
   * meaningful when `detail.kind === "paylink"`.
   */
  onShareLink?: () => void
  /**
   * Fires when the user taps "Reclaim funds" on the paylink detail sheet.
   * Only fires when `detail.paylink.refundEligible === true`. React decodes
   * the row's refund params and dispatches the creator-side refund.
   */
  onRefund?: () => void
  /**
   * Fires when the user taps the contact-identity hero. Only fires when
   * `detail.contact` is set. React closes the tx-detail sheet and
   * navigates to the contact's chat in the payments tab via the
   * `?openContactId=<id>` URL handoff.
   */
  onShowContact?: () => void
  /**
   * Fires when the user taps "Cancel link" on an unclaimed paylink detail
   * (`detail.kind === "paylink"` with `bottomAction === "cancelReclaim"`).
   * The React side reconstructs the paylink params from the stored URL and
   * runs the escrow refund. See `PaylinkRefundController`.
   */
  onCancelReclaim?: () => void
}

// ─── NativeMigrationTerminalCardsView — STAGED, UNVERIFIED (needs a device build) ──
export interface NativeMigrationTerminalCardsViewProps extends ViewProps {
  visible: boolean
  /**
   * Mirrors the MigrationFlowPhase union (+ "idle"), incl. the post-migration address-update.
   * Only "done"/"failed" render a card; every other phase renders nothing (banner/sheet/toast
   * own those states).
   */
  phase:
    | "idle"
    | "discovering"
    | "exiting"
    | "withdrawing"
    | "awaitingExecution"
    | "reclaiming"
    | "done"
    | "failed"
    | "addressUpdatePrompt"
    | "updatingAddress"
    | "addressUpdatePending"
  /** Migrated amount, display string. */
  amount: string
  /** Deposits that could not be exited (shown on the done card). */
  residualCount?: number
  errorMessage?: string
  onRetry?: () => void
  onDismiss?: () => void
}

// ─── NativeMigrationToastView — STAGED, UNVERIFIED (needs a device build) ───
export interface NativeMigrationToastViewProps extends ViewProps {
  visible: boolean
  /** Toast phase; only "confirm" is tappable (fires onContinue). */
  state: "working" | "signing" | "confirm" | "finishing"
  /** Label override; omitted uses the per-state default copy. */
  label?: string
  /** Optional footnote under the label. */
  detail?: string
  onContinue?: () => void
}

// ─── NativeMigrationStartSheetView — STAGED, UNVERIFIED (needs a device build) ───
export interface NativeMigrationStartSheetViewProps extends ViewProps {
  visible: boolean
  /** Sheet step; dismissal is locked only while "signing". */
  step: "pitch" | "explainer" | "signing" | "retry"
  /** Pitch CTA ("Upgrade now"). */
  onStart?: () => void
  /** Explainer "Continue" / retry "Try again". */
  onContinue?: () => void
  /** Pitch "Learn more" — no destination yet. */
  onLearnMore?: () => void
  /** Back button, "Not now", or swipe-dismiss (never fires while "signing"). */
  onDismiss?: () => void
}

// ─── NativeConnectWalletView ────────────────────────────────────────────────

export interface WalletItemData {
  id: string
  name: string
  imageUrl?: string
  isConnected?: boolean
  isRecent?: boolean
  /** Bundled asset-catalog logo name. When set, the row renders this asset
   *  instead of fetching `imageUrl` (for wallets whose remote logo is a
   *  placeholder, e.g. Coinbase, and the synthetic WalletConnect row). */
  logoName?: string
}

export interface NativeConnectWalletViewProps extends ViewProps {
  visible: boolean
  wallets: WalletItemData[]
  connectionStatus: string
  connectedWalletId?: string
  onWalletTap?: (event: { nativeEvent: { id: string } }) => void
  onOtherWalletsTap?: () => void
  onTransferManuallyTap?: () => void
  onBack?: () => void
}

// ─── NativeWalletDetailView ─────────────────────────────────────────────────

export interface NativeWalletDetailViewProps extends ViewProps {
  visible: boolean
  walletName: string
  walletAddress: string
  walletImageUrl?: string
  recipientName?: string
  recipientHandle?: string
  balance: string
  balanceLoading?: boolean
  currency: string
  txStatus: string
  /** Flat deposit fee as a decimal string (e.g. "0.25"). Empty until read. */
  depositFee?: string
  /** True once the on-chain fee has been read; gates the net breakdown. */
  feeReady?: boolean
  onAddFundsTap?: (event: { nativeEvent: { amount: string } }) => void
  onAmountChipTap?: (event: { nativeEvent: { amount: string } }) => void
  onBack?: () => void
}

// ─── NativeManualTransferView ───────────────────────────────────────────────

export interface NativeManualTransferViewProps extends ViewProps {
  visible: boolean
  /** CREATE2 stealth deposit address — regenerates on refresh tap. */
  depositAddress: string
  /** Display ticker for the supported token, e.g. "BOLD". */
  tokenSymbol: string
  /** Display name for the supported chain, e.g. "Ethereum". */
  networkName: string
  /** Optional remote URL for the token logo. Falls back to a rendered "$" icon. */
  tokenLogoUrl?: string
  /** True while a regenerate call is in flight — the refresh icon shows a spinner. */
  isGenerating: boolean
  /**
   * String the QR should encode. Typically an EIP-681 URI of the form
   * `ethereum:<TOKEN_CONTRACT>@<CHAIN_ID>/transfer?address=<RECIPIENT>` so
   * scanning wallets pre-fill the network/token/recipient. The same string
   * is shared from the Share button so the QR and Share flow stay in sync.
   */
  qrPayload: string
  /**
   * Address-lifetime caveat rendered under the warning banner (e.g. the SIPA
   * path's single-use, ~24h-validity framing). Empty/omitted hides the row —
   * legacy stealth addresses have no expiry to warn about.
   */
  validityNote?: string
  /** Flat deposit fee as a decimal string (e.g. "0.25"). Empty until read. */
  depositFee?: string
  /** True once the on-chain fee has been read; gates the fee card. */
  feeReady?: boolean
  onCopyTap?: () => void
  onShareTap?: () => void
  onRefreshTap?: () => void
  onBack?: () => void
}

// ─── NativeReceiveEthAddressView ────────────────────────────────────────────

export interface NativeReceiveEthAddressViewProps extends ViewProps {
  visible: boolean
  /** Full 0x CREATE2 stealth deposit address. Empty while generating. */
  depositAddress: string
  /** Display ticker for the supported token, e.g. "BOLD". */
  tokenSymbol: string
  /** Display name for the supported chain, e.g. "Ethereum". */
  networkName: string
  /** True while a regenerate call is in flight. */
  isGenerating: boolean
  /** Flat deposit fee as a decimal string (e.g. "0.25"). Empty until read. */
  depositFee?: string
  /** True once the on-chain fee has been read; gates the fee row. */
  feeReady?: boolean
  onCopyTap?: () => void
  /** Regenerate the one-time deposit address. */
  onRefreshTap?: () => void
  onShareTap?: () => void
  onConnectWalletTap?: () => void
  onHelpTap?: () => void
  onBack?: () => void
}

// ─── NativeReceiveWalletPickerView ──────────────────────────────────────────

export interface NativeReceiveWalletPickerViewProps extends ViewProps {
  visible: boolean
  /** Wallets to list (Rainbow / MetaMask / Coinbase / WalletConnect). */
  wallets: WalletItemData[]
  onWalletTap?: (event: { nativeEvent: { id: string } }) => void
  onHelpTap?: () => void
  onBack?: () => void
}

// ─── NativeReceiveEthAmountView ─────────────────────────────────────────────

export interface NativeReceiveEthAmountViewProps extends ViewProps {
  visible: boolean
  /** Connected wallet name (nav title), e.g. "Rainbow". */
  walletName: string
  /** Connected wallet address, pre-truncated for display. */
  walletAddress: string
  /** Connected wallet balance string, e.g. "$200". */
  balance: string
  currency: string
  networkName: string
  /** "idle" | "awaiting_signature" — drives the CTA loading state. */
  txStatus: string
  /** Flat deposit fee as a decimal string (e.g. "0.25"). Empty until read. */
  depositFee?: string
  /** True once the on-chain fee has been read; gates the net breakdown. */
  feeReady?: boolean
  onSendMoney?: (event: { nativeEvent: { amount: string } }) => void
  onBack?: () => void
}

// ─── NativeReceiveDetailView ────────────────────────────────────────────────

export interface NativeReceiveDetailViewProps extends ViewProps {
  visible: boolean
  /** "pending" | "completed" — in-progress (gold spinner) vs Completed (green). */
  status: string
  /** Formatted net amount that credits the L2 balance, e.g. "$99.75". */
  amount: string
  /** Connected wallet address funds came from, pre-truncated. */
  fromAddress: string
  /** Formatted record date, e.g. "Today, 14:32". */
  dateText: string
  /** Formatted deposit fee, e.g. "$0.25"; "Free" when the fee is unknown. */
  feeText?: string
  estimatedTime: string
  /** In-progress remaining-time text, e.g. "3 minutes...". */
  statusRemaining: string
  currency: string
  networkName: string
  onClose?: () => void
}

// ─── NativeReceiveMoneyLinkView ─────────────────────────────────────────────

export interface NativeReceiveMoneyLinkViewProps extends ViewProps {
  visible: boolean
  /** "form" (collect amount/note/expiry) | "result" (QR + share/copy). */
  step: "form" | "result"
  /** The user's pay-to identity, e.g. "honktheg00se.zk.money". */
  userAddress: string
  /** Full generated link the QR encodes (set by React after "Create link"). */
  linkUrl: string
  /** Truncated link for display, e.g. "honktheg00se.zk.money/(...)". */
  linkDisplay: string
  /** Result details: formatted amount ("$10" or "Any amount"). */
  amountLabel: string
  /** Result details: optional note (empty hides the row). */
  note: string
  /** Result details: expiry duration, e.g. "7 days". */
  expiryLabel: string
  /** Offers the "~5 min (test)" expiry row (dev builds only). */
  showTestExpiryOption?: boolean
  onCreateLink?: (event: {
    nativeEvent: { amount: string; note: string; expirationDays: number }
  }) => void
  onCopyLink?: () => void
  onShareLink?: () => void
  onBack?: () => void
}

// ─── NativeRequestResultSheetView ───────────────────────────────────────────

export interface NativeRequestResultSheetViewProps extends ViewProps {
  visible: boolean
  title: string
  variant: "sent" | "declined"
  onFinished?: () => void
}

// ─── NativeRequestPayView ────────────────────────────────────────────────────

export interface NativeRequestPayViewProps extends ViewProps {
  visible: boolean
  step: "review" | "sending" | "success" | "declined" | "error"
  /** Bare tag of the requester, e.g. "cyphergirl" (the view adds the "@"). */
  requesterTag: string
  /** Formatted amount, e.g. "$50.25". */
  amountLabel: string
  dateLabel: string
  /** Optional note (empty hides the row). */
  note: string
  /** Expiry duration, e.g. "7 days" (empty hides the row). */
  expiryLabel: string
  errorMessage: string
  /** Pauses the sending countdown while the passkey modal is up. */
  signing: boolean
  onBack?: () => void
  onSendTap?: () => void
  onDeclineTap?: () => void
  onCancelSending?: () => void
  onRetry?: () => void
  onFinished?: () => void
}

// ─── NativeErrorModalView ────────────────────────────────────────────────────

export interface NativeErrorModalViewProps extends ViewProps {
  visible: boolean
  title: string
  message: string
  /** Raw technical payload, rendered smaller under the message. */
  detail?: string
  /** Show the Report button. Off by default. */
  showReport?: boolean
  onDismiss?: () => void
  onReport?: () => void
}

// ─── Platform-specific view resolution ───────────────────────────────────────

const Fallback = (props: ViewProps) => React.createElement(View, props)

function resolveViews() {
  if (Platform.OS === "ios") {
    return {
      home: requireNativeViewManager<NativeHomeViewProps>(
        "NativeHome",
      ) as React.ComponentType<NativeHomeViewProps>,
      addFundsSheet: requireNativeViewManager<NativeAddFundsSheetViewProps>(
        "NativeAddFundsSheet",
      ) as React.ComponentType<NativeAddFundsSheetViewProps>,
      onchainWithdraw: requireNativeViewManager<NativeOnchainWithdrawViewProps>(
        "NativeOnchainWithdraw",
      ) as React.ComponentType<NativeOnchainWithdrawViewProps>,
      withdrawFunds: requireNativeViewManager<NativeWithdrawFundsViewProps>(
        "NativeWithdrawFunds",
      ) as React.ComponentType<NativeWithdrawFundsViewProps>,
      newPayment: requireNativeViewManager<NativeNewPaymentViewProps>(
        "NativeNewPayment",
      ) as React.ComponentType<NativeNewPaymentViewProps>,
      addContactSheet: requireNativeViewManager<NativeAddContactSheetViewProps>(
        "NativeAddContactSheet",
      ) as React.ComponentType<NativeAddContactSheetViewProps>,
      contacts: requireNativeViewManager<NativeContactsViewProps>(
        "NativeContacts",
      ) as React.ComponentType<NativeContactsViewProps>,
      contactDetail: requireNativeViewManager<NativeContactDetailViewProps>(
        "NativeContactDetail",
      ) as React.ComponentType<NativeContactDetailViewProps>,
      contactAmountFlow: requireNativeViewManager<NativeContactAmountFlowViewProps>(
        "NativeContactAmountFlow",
      ) as React.ComponentType<NativeContactAmountFlowViewProps>,
      activity: requireNativeViewManager<NativeActivityViewProps>(
        "NativeActivity",
      ) as React.ComponentType<NativeActivityViewProps>,
      bootLoading: requireNativeViewManager<NativeBootLoadingViewProps>(
        "NativeBootLoading",
      ) as React.ComponentType<NativeBootLoadingViewProps>,
      onboardingV3Welcome: requireNativeViewManager<NativeOnboardingV3WelcomeViewProps>(
        "NativeOnboardingV3Welcome",
      ) as React.ComponentType<NativeOnboardingV3WelcomeViewProps>,
      onboardingV3Tutorial: requireNativeViewManager<NativeOnboardingV3TutorialViewProps>(
        "NativeOnboardingV3Tutorial",
      ) as React.ComponentType<NativeOnboardingV3TutorialViewProps>,
      profileTab: requireNativeViewManager<NativeProfileTabViewProps>(
        "NativeProfileTab",
      ) as React.ComponentType<NativeProfileTabViewProps>,
      securityPrivacy: requireNativeViewManager<NativeSecurityPrivacyViewProps>(
        "NativeSecurityPrivacy",
      ) as React.ComponentType<NativeSecurityPrivacyViewProps>,
      accountPrivacy: requireNativeViewManager<NativeAccountPrivacyViewProps>(
        "NativeAccountPrivacy",
      ) as React.ComponentType<NativeAccountPrivacyViewProps>,
      editTagSheet: requireNativeViewManager<NativeEditTagSheetViewProps>(
        "NativeEditTagSheet",
      ) as React.ComponentType<NativeEditTagSheetViewProps>,
      sendFundsLink: requireNativeViewManager<NativeSendFundsLinkViewProps>(
        "NativeSendFundsLink",
      ) as React.ComponentType<NativeSendFundsLinkViewProps>,
      claimPaylink: requireNativeViewManager<NativeClaimPaylinkViewProps>(
        "NativeClaimPaylink",
      ) as React.ComponentType<NativeClaimPaylinkViewProps>,
      connectWallet: requireNativeViewManager<NativeConnectWalletViewProps>(
        "NativeConnectWallet",
      ) as React.ComponentType<NativeConnectWalletViewProps>,
      walletDetail: requireNativeViewManager<NativeWalletDetailViewProps>(
        "NativeWalletDetail",
      ) as React.ComponentType<NativeWalletDetailViewProps>,
      manualTransfer: requireNativeViewManager<NativeManualTransferViewProps>(
        "NativeManualTransfer",
      ) as React.ComponentType<NativeManualTransferViewProps>,
      receiveEthAddress: requireNativeViewManager<NativeReceiveEthAddressViewProps>(
        "NativeReceiveEthAddress",
      ) as React.ComponentType<NativeReceiveEthAddressViewProps>,
      receiveWalletPicker: requireNativeViewManager<NativeReceiveWalletPickerViewProps>(
        "NativeReceiveWalletPicker",
      ) as React.ComponentType<NativeReceiveWalletPickerViewProps>,
      receiveEthAmount: requireNativeViewManager<NativeReceiveEthAmountViewProps>(
        "NativeReceiveEthAmount",
      ) as React.ComponentType<NativeReceiveEthAmountViewProps>,
      receiveDetail: requireNativeViewManager<NativeReceiveDetailViewProps>(
        "NativeReceiveDetail",
      ) as React.ComponentType<NativeReceiveDetailViewProps>,
      receiveMoneyLink: requireNativeViewManager<NativeReceiveMoneyLinkViewProps>(
        "NativeReceiveMoneyLink",
      ) as React.ComponentType<NativeReceiveMoneyLinkViewProps>,
      requestResultSheet: requireNativeViewManager<NativeRequestResultSheetViewProps>(
        "NativeRequestResultSheet",
      ) as React.ComponentType<NativeRequestResultSheetViewProps>,
      requestPay: requireNativeViewManager<NativeRequestPayViewProps>(
        "NativeRequestPay",
      ) as React.ComponentType<NativeRequestPayViewProps>,
      notifications: requireNativeViewManager<NativeNotificationsViewProps>(
        "NativeNotifications",
      ) as React.ComponentType<NativeNotificationsViewProps>,
      qr: requireNativeViewManager<NativeQRViewProps>(
        "NativeQR",
      ) as React.ComponentType<NativeQRViewProps>,
      qrScanner: requireNativeViewManager<NativeQRScannerViewProps>(
        "NativeQRScanner",
      ) as React.ComponentType<NativeQRScannerViewProps>,
      story: requireNativeViewManager<NativeStoryViewProps>(
        "NativeStory",
      ) as React.ComponentType<NativeStoryViewProps>,
      txDetail: requireNativeViewManager<NativeTxDetailViewProps>(
        "NativeTxDetail",
      ) as React.ComponentType<NativeTxDetailViewProps>,
      errorModal: requireNativeViewManager<NativeErrorModalViewProps>(
        "NativeErrorModal",
      ) as React.ComponentType<NativeErrorModalViewProps>,
      migrationTerminalCards: requireNativeViewManager<NativeMigrationTerminalCardsViewProps>(
        "NativeMigrationTerminalCards",
      ) as React.ComponentType<NativeMigrationTerminalCardsViewProps>,
      migrationToast: requireNativeViewManager<NativeMigrationToastViewProps>(
        "NativeMigrationToast",
      ) as React.ComponentType<NativeMigrationToastViewProps>,
      migrationStartSheet: requireNativeViewManager<NativeMigrationStartSheetViewProps>(
        "NativeMigrationStartSheet",
      ) as React.ComponentType<NativeMigrationStartSheetViewProps>,
    }
  }
  return {
    home: Fallback as React.ComponentType<NativeHomeViewProps>,
    addFundsSheet: Fallback as React.ComponentType<NativeAddFundsSheetViewProps>,
    onchainWithdraw: Fallback as React.ComponentType<NativeOnchainWithdrawViewProps>,
    withdrawFunds: Fallback as React.ComponentType<NativeWithdrawFundsViewProps>,
    newPayment: Fallback as React.ComponentType<NativeNewPaymentViewProps>,
    addContactSheet: Fallback as React.ComponentType<NativeAddContactSheetViewProps>,
    contacts: Fallback as React.ComponentType<NativeContactsViewProps>,
    contactDetail: Fallback as React.ComponentType<NativeContactDetailViewProps>,
    contactAmountFlow: Fallback as React.ComponentType<NativeContactAmountFlowViewProps>,
    activity: Fallback as React.ComponentType<NativeActivityViewProps>,
    bootLoading: Fallback as React.ComponentType<NativeBootLoadingViewProps>,
    onboardingV3Welcome: Fallback as React.ComponentType<NativeOnboardingV3WelcomeViewProps>,
    onboardingV3Tutorial: Fallback as React.ComponentType<NativeOnboardingV3TutorialViewProps>,
    profileTab: Fallback as React.ComponentType<NativeProfileTabViewProps>,
    securityPrivacy: Fallback as React.ComponentType<NativeSecurityPrivacyViewProps>,
    accountPrivacy: Fallback as React.ComponentType<NativeAccountPrivacyViewProps>,
    editTagSheet: Fallback as React.ComponentType<NativeEditTagSheetViewProps>,
    sendFundsLink: Fallback as React.ComponentType<NativeSendFundsLinkViewProps>,
    claimPaylink: Fallback as React.ComponentType<NativeClaimPaylinkViewProps>,
    connectWallet: Fallback as React.ComponentType<NativeConnectWalletViewProps>,
    walletDetail: Fallback as React.ComponentType<NativeWalletDetailViewProps>,
    manualTransfer: Fallback as React.ComponentType<NativeManualTransferViewProps>,
    receiveEthAddress: Fallback as React.ComponentType<NativeReceiveEthAddressViewProps>,
    receiveWalletPicker: Fallback as React.ComponentType<NativeReceiveWalletPickerViewProps>,
    receiveEthAmount: Fallback as React.ComponentType<NativeReceiveEthAmountViewProps>,
    receiveDetail: Fallback as React.ComponentType<NativeReceiveDetailViewProps>,
    receiveMoneyLink: Fallback as React.ComponentType<NativeReceiveMoneyLinkViewProps>,
    requestResultSheet: Fallback as React.ComponentType<NativeRequestResultSheetViewProps>,
    requestPay: Fallback as React.ComponentType<NativeRequestPayViewProps>,
    notifications: Fallback as React.ComponentType<NativeNotificationsViewProps>,
    qr: Fallback as React.ComponentType<NativeQRViewProps>,
    qrScanner: Fallback as React.ComponentType<NativeQRScannerViewProps>,
    story: Fallback as React.ComponentType<NativeStoryViewProps>,
    txDetail: Fallback as React.ComponentType<NativeTxDetailViewProps>,
    errorModal: Fallback as React.ComponentType<NativeErrorModalViewProps>,
    migrationTerminalCards: Fallback as React.ComponentType<NativeMigrationTerminalCardsViewProps>,
    migrationToast: Fallback as React.ComponentType<NativeMigrationToastViewProps>,
    migrationStartSheet: Fallback as React.ComponentType<NativeMigrationStartSheetViewProps>,
  }
}

const views = resolveViews()

export const NativeHomeView = views.home
export const NativeAddFundsSheetView = views.addFundsSheet
export const NativeOnchainWithdrawView = views.onchainWithdraw
export const NativeWithdrawFundsView = views.withdrawFunds
export const NativeNewPaymentView = views.newPayment
export const NativeAddContactSheetView = views.addContactSheet
export const NativeContactsView = views.contacts
export const NativeContactDetailView = views.contactDetail
export const NativeContactAmountFlowView = views.contactAmountFlow
export const NativeActivityView = views.activity
export const NativeBootLoadingView = views.bootLoading
export const NativeOnboardingV3WelcomeView = views.onboardingV3Welcome
export const NativeOnboardingV3TutorialView = views.onboardingV3Tutorial
export const NativeProfileTabView = views.profileTab
export const NativeSecurityPrivacyView = views.securityPrivacy
export const NativeAccountPrivacyView = views.accountPrivacy
export const NativeEditTagSheetView = views.editTagSheet
export const NativeSendFundsLinkView = views.sendFundsLink
export const NativeClaimPaylinkView = views.claimPaylink
export const NativeConnectWalletView = views.connectWallet
export const NativeWalletDetailView = views.walletDetail
export const NativeManualTransferView = views.manualTransfer
export const NativeReceiveEthAddressView = views.receiveEthAddress
export const NativeReceiveWalletPickerView = views.receiveWalletPicker
export const NativeReceiveEthAmountView = views.receiveEthAmount
export const NativeReceiveDetailView = views.receiveDetail
export const NativeReceiveMoneyLinkView = views.receiveMoneyLink
export const NativeRequestResultSheetView = views.requestResultSheet
export const NativeRequestPayView = views.requestPay
export const NativeNotificationsView = views.notifications
export const NativeQRView = views.qr
export const NativeQRScannerView = views.qrScanner
export const NativeStoryView = views.story
export const NativeTxDetailView = views.txDetail
export const NativeErrorModalView = views.errorModal
export const NativeMigrationTerminalCardsView = views.migrationTerminalCards
export const NativeMigrationToastView = views.migrationToast
export const NativeMigrationStartSheetView = views.migrationStartSheet
