import { requireNativeViewManager } from "expo-modules-core"
import React from "react"
import { Platform, View, type ViewProps } from "react-native"

// ─── Types ───────────────────────────────────────────────────────────────────

export interface TabConfig {
  name: string
  label: string
  icon: string // SF Symbol name
}

export type HomeTransactionKind =
  | "received"
  | "sent"
  | "deposit"
  | "withdraw"
  | "incomingRequest"
  | "outgoingLink"

export type HomeTransactionAvatarType = "brandGradient" | "brandGradientIcon" | "image"

export interface NativeHomeTransactionAvatar {
  type: HomeTransactionAvatarType
  /** SF Symbol name when type is `brandGradientIcon`; asset name when type is `image`. */
  name?: string
}

export interface NativeHomeTransactionDTO {
  id: string
  counterparty: string
  timestampMs: number
  amountFormatted: string
  kind: HomeTransactionKind
  pending?: boolean
  counterpartyBadge?: string
  avatar?: NativeHomeTransactionAvatar
}

export type ActivityFilter = "pending" | "received" | "sent" | "deposit" | "withdrawal"

// ─── NativeHomeView ──────────────────────────────────────────────────────────

export interface NativeHomeViewProps extends ViewProps {
  userName: string
  userHandle: string
  balanceAmount: string
  userHasFunded: boolean
  hasUnviewedStory: boolean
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
  onMoreTap?: () => void
  onInviteTap?: () => void
  onInviteDismiss?: () => void
  onBalanceErrorClose?: () => void
  onBalanceErrorReport?: () => void
  onTransactionTap?: (event: { nativeEvent: { id: string } }) => void
  onSeeAllTap?: () => void
}

// ─── NativeTabBarView ────────────────────────────────────────────────────────

export interface NativeTabBarViewProps extends ViewProps {
  activeTab: string
  tabs: TabConfig[]
  onTabPress?: (event: { nativeEvent: { tab: string } }) => void
}

// ─── NativeAddFundsSheetView ─────────────────────────────────────────────────

export interface NativeAddFundsSheetViewProps extends ViewProps {
  visible: boolean
  onDismiss?: () => void
  onConnectWalletTap?: () => void
  onFaucetTap?: () => void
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
  step: "amount" | "confirm" | "sending" | "success" | "failed"
  amount: string
  balance?: string
  balanceRaw?: number
  tokenSymbol?: string
  etaText?: string
  errorMessage?: string
  provingStage?: string
  provingElapsed?: number
  l1TxHash?: string
  onBack?: () => void
  onAmountEntered?: (event: { nativeEvent: { amount: string } }) => void
  onConfirmTap?: () => void
  onDone?: () => void
  onRetry?: () => void
}

// ─── NativeAddressEntrySheetView ─────────────────────────────────────────────

export interface NativeAddressEntrySheetViewProps extends ViewProps {
  visible: boolean
  /** Main sheet title (e.g. "Withdraw to L1", "Send to L1 address"). */
  title?: string
  /** Optional subline under the title. */
  subtitle?: string
  /** Pre-fill the address field (used by the WalletHistory override flow). */
  initialAddress?: string
  /** Pre-fill the alias field. */
  initialAlias?: string
  onDismiss?: () => void
  /**
   * Fires when the user taps Continue on a structurally-valid address.
   * The TS consumer should still pass the address through `viem.getAddress`
   * to enforce EIP-55 checksum before using it downstream.
   */
  onSubmit?: (event: { nativeEvent: { address: string; alias: string } }) => void
}

// ─── NativeNewPaymentView ────────────────────────────────────────────────────

export interface NativeNewPaymentViewProps extends ViewProps {
  visible: boolean
  /** When false, hide the leading back arrow. Defaults to true. Pass `false`
   *  when rendering as a tab root (Payments tab) so there's no dead back
   *  affordance. */
  showBack?: boolean
  contacts?: string
  onBack?: () => void
  onContactTap?: (event: { nativeEvent: { id: string; name: string; tag: string } }) => void
  /** Carries the current search-bar text so the AddContactSheet can pre-fill
   *  `initialTag`. Empty string when the user tapped "+ New Contact" without
   *  typing. */
  onAddContactTap?: (event: { nativeEvent: { tag: string } }) => void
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
  /** JSON-encoded `ContactOption[]` — the user's saved address book. */
  savedContacts?: string
  /** JSON-encoded `ContactOption[]` — pre-resolved sample/directory contacts
   *  the user can tap to add without going through TagService. */
  directoryContacts?: string
  onDismiss?: () => void
  /** User tapped a saved contact in the sheet. Same payload as
   *  `NativeNewPaymentView`'s `onContactTap` so the same handler wires. */
  onContactTap?: (event: { nativeEvent: { id: string; name: string; tag: string } }) => void
  /** User tapped a directory entry. Carries `id` (= bare tag), `name`, and
   *  `tag` (`@x.zk.money`). The TS side adds it to AddressBookStorage
   *  directly using the address from its directory map — no resolveL2. */
  onDirectoryTap?: (event: { nativeEvent: { id: string; name: string; tag: string } }) => void
  /** User tapped the scan icon in the search row. */
  onScanTap?: () => void
  /** User tapped the manual-add CTA in the no-results state. Carries the
   *  typed query as `tag`; TS resolves via TagService.resolveL2. */
  onSubmit?: (event: { nativeEvent: { tag: string; name: string } }) => void
  /** User tapped "Payment link" in the no-results state. */
  onPaymentLinkTap?: () => void
  /** User tapped "Onchain transfer" in the no-results state. */
  onOnchainTransferTap?: () => void
}

// ─── NativeContactsView ──────────────────────────────────────────────────────

export interface NativeContactsViewProps extends ViewProps {
  visible: boolean
  /** JSON-encoded `ContactOption[]` — same shape as NewPayment uses today. */
  contacts: string
  onBack?: () => void
  onContactTap?: (event: { nativeEvent: { id: string; name: string; tag: string } }) => void
  onAddContactTap?: () => void
}

// ─── NativeSendFundsContactView ─────────────────────────────────────────────

export interface NativeSendFundsContactViewProps extends ViewProps {
  visible: boolean
  contactName: string
  contactTag: string
  step: "amount" | "confirm" | "sending" | "success" | "failed"
  amount: string
  fee: string
  errorMessage: string
  provingStage: string
  provingElapsed: number
  onBack?: () => void
  onAmountEntered?: (event: { nativeEvent: { amount: string } }) => void
  onConfirmTap?: () => void
  onDone?: () => void
  onRetry?: () => void
}

// ─── NativeOnboardingView ───────────────────────────────────────────────────

export interface NativeOnboardingViewProps extends ViewProps {
  step: string
  isCreating: boolean
  creationStatus: string
  creationError: string
  tagInput?: string
  tagError?: string
  isRegistering?: boolean
  onNext?: () => void
  onSkip?: () => void
  onCreateAccount?: () => void
  onClaimTag?: (event: { nativeEvent: { tag: string } }) => void
  onTagInputChanged?: (event: { nativeEvent: { text: string } }) => void
  onMaybeLater?: () => void
}

// ─── NativeOnboardingV2VerifyView ───────────────────────────────────────────

export interface NativeOnboardingV2VerifyViewProps extends ViewProps {
  isLoading?: boolean
  onUsePasskey?: () => void
  onExit?: () => void
}

// ─── NativeOnboardingV2WelcomeView ──────────────────────────────────────────

export interface NativeOnboardingV2WelcomeViewProps extends ViewProps {
  handle: string
  displayName: string
  onContinue?: () => void
  onExit?: () => void
}

// ─── NativeContactPaymentHistoryView ────────────────────────────────────────

export interface NativeContactPaymentHistoryViewProps extends ViewProps {
  visible: boolean
  contactName: string
  contactTag: string
  transactions: string
  onBack?: () => void
  onSend?: () => void
  onRequest?: () => void
  onMoreTap?: () => void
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

// ─── NativeEmailAuthSheetView ───────────────────────────────────────────────

export interface NativeEmailAuthSheetViewProps extends ViewProps {
  visible: boolean
  initialEmail: string
  isSubmitting: boolean
  errorMessage: string
  onDismiss?: () => void
  onSubmit?: (event: { nativeEvent: { email: string } }) => void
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
export type SecurityItemKey =
  | "passkey"
  | "email"
  | "biometrics"
  | "secret-key"
  | "signing-key"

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
  onShowTagQR?: () => void
  onReferralTap?: () => void
  onAccountPrivacyTap?: () => void
  onSecurityPrivacyTap?: () => void
  onNotificationsToggle?: (event: { nativeEvent: { enabled: boolean } }) => void
  onOpenExternalUrl?: (event: {
    nativeEvent: { kind: ProfileOpenExternalUrlKind }
  }) => void
}

// ─── NativeSendFundsLinkView ────────────────────────────────────────────────

export interface NativeSendFundsLinkViewProps extends ViewProps {
  visible: boolean
  step: "amount" | "sending" | "share"
  amount: string
  provingStage: string
  provingElapsed: number
  paylinkUrl: string
  createdTimestamp: string
  errorMessage: string
  onBack?: () => void
  onSendTap?: (event: {
    nativeEvent: {
      amount: string
      expirationDays: number
      protectionEnabled: boolean
      validationType: string
      validationValue: string
    }
  }) => void
  onCopyLink?: () => void
  onShareLink?: () => void
  onCancelPaylink?: () => void
  onDone?: () => void
}

// ─── NativeClaimPaylinkView ──────────────────────────────────────────────────

export interface NativeClaimPaylinkViewProps extends ViewProps {
  visible: boolean
  step: "input" | "claiming" | "success" | "error"
  parsedAmount: string
  parsedType: string
  provingStage: string
  provingElapsed: number
  errorMessage: string
  hasCachedProof: boolean
  cachedEmail: string
  onBack?: () => void
  onUrlPasted?: (event: { nativeEvent: { url: string } }) => void
  onClaimDirect?: () => void
  onClaimCached?: () => void
  onClaimWithApple?: () => void
  onClaimWithGoogle?: () => void
  onDone?: () => void
  onRetry?: () => void
}

// ─── NativeActivityView ─────────────────────────────────────────────────────

export interface NativeActivityViewProps extends ViewProps {
  /** JSON-encoded `NativeHomeTransactionDTO[]`. */
  transactions: string
  /** `null` this PR — recovery card is stubbed until the front-core primitive lands. */
  activeFilter?: ActivityFilter | null
  onBack?: () => void
  onFilterChange?: (event: { nativeEvent: { filter: ActivityFilter | null } }) => void
  onTransactionTap?: (event: { nativeEvent: { id: string } }) => void
  onRecoveryTap?: () => void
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
  onClearAll?: () => void
  onNotificationTap?: (event: { nativeEvent: { id: string } }) => void
}

// ─── NativeQRView ───────────────────────────────────────────────────────────

export interface NativeQRViewProps extends ViewProps {
  visible: boolean
  userName: string
  userHandle: string
  payload: string
  displayLabel?: string
  onBack?: () => void
  onHelp?: () => void
  onShare?: () => void
  onScan?: () => void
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
  kind: "pending" | "completed"
  progress?: number
  timeRemaining?: string
}

export interface NativeTxDetailStepDTO {
  label: string
  status: "done" | "active" | "upcoming"
  trailing?: string
}

export interface NativeTxDetailDTO {
  id: string
  kind: "deposit" | "withdrawal" | "transferSent" | "transferReceived"
  counterparty: string
  amountFormatted: string
  createdOn: string
  transactionId: string
  state: NativeTxDetailStateDTO
  steps?: NativeTxDetailStepDTO[]
}

export interface NativeTxDetailViewProps extends ViewProps {
  /** JSON-encoded `NativeTxDetailDTO`, or empty string when no detail is selected. */
  detail: string
  onClose?: () => void
  onDelete?: () => void
}

// ─── NativeConnectWalletView ────────────────────────────────────────────────

export interface WalletItemData {
  id: string
  name: string
  imageUrl?: string
  isConnected?: boolean
  isRecent?: boolean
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
  balance: string
  balanceLoading?: boolean
  currency: string
  txStatus: string
  onAddFundsTap?: (event: { nativeEvent: { amount: string } }) => void
  onAmountChipTap?: (event: { nativeEvent: { amount: string } }) => void
  onBack?: () => void
}

// ─── NativeWalletHistoryView ────────────────────────────────────────────────

export type ProgressStepKey = "l1" | "detect" | "sweep" | "claim" | "done"
export type ProgressStepState = "done" | "current" | "pending" | "failed" | "stalled"

export interface ProgressStep {
  key: ProgressStepKey
  /** Short label shown in the expanded timeline rows. */
  label: string
  state: ProgressStepState
  /** When present, tapping the step row opens this URL in Safari (block explorer). */
  explorerUrl?: string
}

export interface BridgeProgress {
  /** Always 5 entries in fixed order: l1, detect, sweep, claim, done. */
  steps: ProgressStep[]
  /** Current short status, shown under the dot row when collapsed. */
  currentLabel: string
  /** False for terminal phases (done) — bubble should hide all progress UI. */
  isExpandable: boolean
}

export interface WalletHistoryTransaction {
  id: string
  type: "deposit" | "withdrawal"
  amount: string // formatted, e.g. "$25.23" or "-$37.25"
  timeLabel: string // e.g. "16:42"
  dateLabel: string // section header, e.g. "03 February"
  status: string // "awaiting_signature" | "pending" | "confirmed" | "failed" | "idle"
  errorMessage?: string
  /**
   * Flow phase. Empty for non-active transactions.
   * Deposit phases: "" | "detecting" | "sweeping" | "claiming" | "stalled" | "done" | "failed"
   * Withdrawal phases: "submitting" | "l2_mined" | "awaiting_proven"
   *                  | "awaiting_proven_stalled" | "finalizing_l1" | "done" | "failed"
   */
  bridgePhase?: string
  /**
   * Per-step progress payload. Present for non-terminal deposits with phase
   * info. Absent for `done` deposits and for all withdrawals.
   */
  progress?: BridgeProgress
  /**
   * Withdrawal-only. L1 finalization tx hash, set at `done` phase. When
   * present, the bubble renders a "View on Etherscan" link.
   */
  l1TxHash?: string
  /**
   * Withdrawal-only. Authoritative key into WithdrawalStore (l2TxHash when
   * mined, else localId). Passed back by `onRetryFinalizationTap` so the
   * consumer can identify the record to re-submit.
   */
  retryHandle?: string
}

export interface NativeWalletHistoryViewProps extends ViewProps {
  visible: boolean
  walletName: string
  walletAddress: string
  walletImageUrl?: string
  transactions: WalletHistoryTransaction[]
  /** Gates the bottom Withdraw button. Defaults to true in Swift. */
  withdrawEnabled?: boolean
  onDepositAgainTap?: () => void
  onWithdrawTap?: () => void
  /** User tapped the "Withdraw to a different address" text link. */
  onWithdrawToNewAddressTap?: () => void
  /** User tapped Retry finalization on a failed withdrawal bubble. */
  onRetryFinalizationTap?: (event: { nativeEvent: { handle: string } }) => void
  /** User tapped "View on Etherscan" on a done withdrawal bubble. */
  onOpenExplorer?: (event: { nativeEvent: { hash: string } }) => void
  onBack?: () => void
}

// ─── NativeManualTransferView ───────────────────────────────────────────────

export interface NativeManualTransferViewProps extends ViewProps {
  visible: boolean
  /** CREATE2 stealth deposit address — regenerates on refresh tap. */
  depositAddress: string
  /** Display ticker for the supported token, e.g. "USDC". */
  tokenSymbol: string
  /** Display name for the supported chain, e.g. "Ethereum (ERC20)". */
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
  onCopyTap?: () => void
  onShareTap?: () => void
  onRefreshTap?: () => void
  onBack?: () => void
}

// ─── NativeErrorScreenView ──────────────────────────────────────────────────

export interface NativeErrorScreenViewProps extends ViewProps {
  /** Big gradient title shown under the shield icon. */
  primaryText: string
  /** Body copy under the title. Pass an empty string to hide. */
  secondaryText: string
  /** Label on the bottom pill action button. */
  buttonLabel: string
  /**
   * When true, the top-right glass-circle close button is rendered and taps
   * fire `onDismiss`. When false (or omitted), the close affordance is hidden
   * and the only way out is the action button. Stand-in for the SwiftUI-side
   * `onDismiss != nil` semantics, since Expo Modules can't introspect whether
   * the JS callback prop is wired.
   */
  dismissable?: boolean
  onAction?: (event: { nativeEvent: {} }) => void
  onDismiss?: (event: { nativeEvent: {} }) => void
}

// ─── Platform-specific view resolution ───────────────────────────────────────

const Fallback = (props: ViewProps) => React.createElement(View, props)

function resolveViews() {
  if (Platform.OS === "ios") {
    return {
      home: requireNativeViewManager<NativeHomeViewProps>(
        "NativeHome",
      ) as React.ComponentType<NativeHomeViewProps>,
      tabBar: requireNativeViewManager<NativeTabBarViewProps>(
        "NativeTabBar",
      ) as React.ComponentType<NativeTabBarViewProps>,
      addFundsSheet: requireNativeViewManager<NativeAddFundsSheetViewProps>(
        "NativeAddFundsSheet",
      ) as React.ComponentType<NativeAddFundsSheetViewProps>,
      addressEntrySheet: requireNativeViewManager<NativeAddressEntrySheetViewProps>(
        "NativeAddressEntrySheet",
      ) as React.ComponentType<NativeAddressEntrySheetViewProps>,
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
      sendFundsContact: requireNativeViewManager<NativeSendFundsContactViewProps>(
        "NativeSendFundsContact",
      ) as React.ComponentType<NativeSendFundsContactViewProps>,
      contactPaymentHistory: requireNativeViewManager<NativeContactPaymentHistoryViewProps>(
        "NativeContactPaymentHistory",
      ) as React.ComponentType<NativeContactPaymentHistoryViewProps>,
      activity: requireNativeViewManager<NativeActivityViewProps>(
        "NativeActivity",
      ) as React.ComponentType<NativeActivityViewProps>,
      onboarding: requireNativeViewManager<NativeOnboardingViewProps>(
        "NativeOnboarding",
      ) as React.ComponentType<NativeOnboardingViewProps>,
      onboardingV2Verify: requireNativeViewManager<NativeOnboardingV2VerifyViewProps>(
        "NativeOnboardingV2Verify",
      ) as React.ComponentType<NativeOnboardingV2VerifyViewProps>,
      onboardingV2Welcome: requireNativeViewManager<NativeOnboardingV2WelcomeViewProps>(
        "NativeOnboardingV2Welcome",
      ) as React.ComponentType<NativeOnboardingV2WelcomeViewProps>,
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
      emailAuthSheet: requireNativeViewManager<NativeEmailAuthSheetViewProps>(
        "NativeEmailAuthSheet",
      ) as React.ComponentType<NativeEmailAuthSheetViewProps>,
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
      walletHistory: requireNativeViewManager<NativeWalletHistoryViewProps>(
        "NativeWalletHistory",
      ) as React.ComponentType<NativeWalletHistoryViewProps>,
      manualTransfer: requireNativeViewManager<NativeManualTransferViewProps>(
        "NativeManualTransfer",
      ) as React.ComponentType<NativeManualTransferViewProps>,
      errorScreen: requireNativeViewManager<NativeErrorScreenViewProps>(
        "NativeErrorScreen",
      ) as React.ComponentType<NativeErrorScreenViewProps>,
      notifications: requireNativeViewManager<NativeNotificationsViewProps>(
        "NativeNotifications",
      ) as React.ComponentType<NativeNotificationsViewProps>,
      qr: requireNativeViewManager<NativeQRViewProps>(
        "NativeQR",
      ) as React.ComponentType<NativeQRViewProps>,
      story: requireNativeViewManager<NativeStoryViewProps>(
        "NativeStory",
      ) as React.ComponentType<NativeStoryViewProps>,
      txDetail: requireNativeViewManager<NativeTxDetailViewProps>(
        "NativeTxDetail",
      ) as React.ComponentType<NativeTxDetailViewProps>,
    }
  }
  return {
    home: Fallback as React.ComponentType<NativeHomeViewProps>,
    tabBar: Fallback as React.ComponentType<NativeTabBarViewProps>,
    addFundsSheet: Fallback as React.ComponentType<NativeAddFundsSheetViewProps>,
    addressEntrySheet: Fallback as React.ComponentType<NativeAddressEntrySheetViewProps>,
    withdrawFunds: Fallback as React.ComponentType<NativeWithdrawFundsViewProps>,
    newPayment: Fallback as React.ComponentType<NativeNewPaymentViewProps>,
    addContactSheet: Fallback as React.ComponentType<NativeAddContactSheetViewProps>,
    contacts: Fallback as React.ComponentType<NativeContactsViewProps>,
    sendFundsContact: Fallback as React.ComponentType<NativeSendFundsContactViewProps>,
    contactPaymentHistory: Fallback as React.ComponentType<NativeContactPaymentHistoryViewProps>,
    activity: Fallback as React.ComponentType<NativeActivityViewProps>,
    onboarding: Fallback as React.ComponentType<NativeOnboardingViewProps>,
    onboardingV2Verify: Fallback as React.ComponentType<NativeOnboardingV2VerifyViewProps>,
    onboardingV2Welcome: Fallback as React.ComponentType<NativeOnboardingV2WelcomeViewProps>,
    profileTab: Fallback as React.ComponentType<NativeProfileTabViewProps>,
    securityPrivacy: Fallback as React.ComponentType<NativeSecurityPrivacyViewProps>,
    accountPrivacy: Fallback as React.ComponentType<NativeAccountPrivacyViewProps>,
    editTagSheet: Fallback as React.ComponentType<NativeEditTagSheetViewProps>,
    emailAuthSheet: Fallback as React.ComponentType<NativeEmailAuthSheetViewProps>,
    sendFundsLink: Fallback as React.ComponentType<NativeSendFundsLinkViewProps>,
    claimPaylink: Fallback as React.ComponentType<NativeClaimPaylinkViewProps>,
    connectWallet: Fallback as React.ComponentType<NativeConnectWalletViewProps>,
    walletDetail: Fallback as React.ComponentType<NativeWalletDetailViewProps>,
    walletHistory: Fallback as React.ComponentType<NativeWalletHistoryViewProps>,
    manualTransfer: Fallback as React.ComponentType<NativeManualTransferViewProps>,
    errorScreen: Fallback as React.ComponentType<NativeErrorScreenViewProps>,
    notifications: Fallback as React.ComponentType<NativeNotificationsViewProps>,
    qr: Fallback as React.ComponentType<NativeQRViewProps>,
    story: Fallback as React.ComponentType<NativeStoryViewProps>,
    txDetail: Fallback as React.ComponentType<NativeTxDetailViewProps>,
  }
}

const views = resolveViews()

export const NativeHomeView = views.home
export const NativeTabBarView = views.tabBar
export const NativeAddFundsSheetView = views.addFundsSheet
export const NativeAddressEntrySheetView = views.addressEntrySheet
export const NativeWithdrawFundsView = views.withdrawFunds
export const NativeNewPaymentView = views.newPayment
export const NativeAddContactSheetView = views.addContactSheet
export const NativeContactsView = views.contacts
export const NativeSendFundsContactView = views.sendFundsContact
export const NativeContactPaymentHistoryView = views.contactPaymentHistory
export const NativeActivityView = views.activity
export const NativeOnboardingView = views.onboarding
export const NativeOnboardingV2VerifyView = views.onboardingV2Verify
export const NativeOnboardingV2WelcomeView = views.onboardingV2Welcome
export const NativeProfileTabView = views.profileTab
export const NativeSecurityPrivacyView = views.securityPrivacy
export const NativeAccountPrivacyView = views.accountPrivacy
export const NativeEditTagSheetView = views.editTagSheet
export const NativeEmailAuthSheetView = views.emailAuthSheet
export const NativeSendFundsLinkView = views.sendFundsLink
export const NativeClaimPaylinkView = views.claimPaylink
export const NativeConnectWalletView = views.connectWallet
export const NativeWalletDetailView = views.walletDetail
export const NativeWalletHistoryView = views.walletHistory
export const NativeManualTransferView = views.manualTransfer
export const NativeErrorScreenView = views.errorScreen
export const NativeNotificationsView = views.notifications
export const NativeQRView = views.qr
export const NativeStoryView = views.story
export const NativeTxDetailView = views.txDetail
