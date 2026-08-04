/**
 * User-facing strings, transcribed verbatim from the ULT-560 specs.
 *
 * Kept together so copy can be diffed against the ticket without reading the components.
 * The privacy claims (`VERIFY_SHARED.privacyBanner`, `SIGNATURE_HELPER`, `SHARE_TAG.helper`) are
 * pending Niall/Martin sign-off (ULT-461) and are expected to be swapped wholesale.
 */

import type { RoleId } from "./mocks"

export const BADGE_EARLY_ACCESS = { label: "Early access", state: "Open" } as const

export const LANDING = {
  headline: "Private payments on Ethereum",
  subhead: "Send and receive funds onchain without getting exposed.",
  /** Renders as "1,200 joined in the last 24 hours" with the live count substituted. */
  joinedSuffix: "joined in the last 24 hours",
  cta: "Join waitlist with X",
  microcopy: "We only collect your X handle and no other data",
  callouts: [
    { title: "Claim your @tag", body: "Your X handle becomes your payment address" },
    { title: "Jump the queue", body: "Share your tag or invite friends to move up the waitlist" },
    { title: "Early access", body: "Verify as a past zk.money user to unlock early access" },
  ],
} as const

export const ON_THE_LIST = {
  positionLabel: "Position",
  headline: "You're on the list!",
  /** `{tag}` is replaced with the user's full tag, e.g. "honktheg00se.zk.money". */
  subhead: "'{tag}' is now your private payments tag.",
  prompt: "Jump the queue by sharing your @tag on X",
  cta: "Share on X",
  skip: "Skip",
} as const

/**
 * Drops the trailing "X" from a CTA whose button renders it as the logo glyph, as in the frames —
 * so "Join waitlist with X" is labelled "Join waitlist with" beside an X mark.
 */
export function ctaBeforeXLogo(cta: string): string {
  return cta.replace(/\s+X$/, "")
}

export const QUEUE = {
  positionLabel: "Queue position",
  /** `{n}` is replaced with the spots gained today. */
  delta: "You moved up +{n} spots today!",
  /** `{n}` is replaced with the estimated wait in days. */
  estimatedWait: "Estimated wait: ~{n} days",
  sectionHeader: "Additional ways to earn early access",
  notificationsLink: "Get notified when you're off the waitlist",
  rewardQueueJump: "Queue jump",
  statusVerified: "Verified",
  statusCompleted: "Completed",
  /** `{n}` is replaced with the referral join count. */
  statusJoined: "{n} joined",
  ctaVerify: "Verify",
  ctaShare: "Share X",
  ctaInvite: "Invite",
} as const

export const SHARE_CARD = {
  heading: "I joined zk.money",
  pill: "Join the zk.money waitlist",
  /** `{username}` is replaced with the user's handle. */
  caption: "From invite.zk.money/?{username}",
} as const

export const SHARE_TAG = {
  title: "Share your @tag on X",
  subtext: "Show your support for private payments by sharing your @tag.",
  cta: "Share on X",
  helper:
    "Your X handle is your payment tag 'handle.zk.money' instead of a complex 0x address. Your balance and history stay private.",
  successEyebrow: "Moved up the queue!",
  successTitle: "You're getting closer to access!",
  successBody: "Every friend who joins using your link moves you up one spot.",
  successCta: "Back to dashboard",
  /** Pre-filled X compose draft, shared by both entry points. */
  postDraft:
    "No one should see what I spend my money on. Now, no one can. Public tags... private everything else. Powered by zk.money.",
} as const

export const INVITE = {
  badge: "Queue jump",
  title: "Invite friends",
  subtext: "Show your support for private payments by sharing your invitation.",
  chipTitle: "Invite friends",
  chipReward: "Queue jump each",
  fieldLabel: "Referral link",
  copy: "Copy link",
  copied: "Copied!",
  share: "Share",
  shareSheetTitle: "Share",
  /** Body used when a share target takes prefilled text. */
  message:
    "No one should see what I spend my money on. Now, no one can. Public tags... private everything else.",
  messageLinkPrefix: "Join the waitlist for private payments:",
} as const

export const NOTIFICATIONS = {
  title: "How should we reach out when you are off the waitlist?",
  pushLabel: "Push notifications",
  pushCta: "Enable",
  pushEnabled: "Enabled",
  emailLabel: "Email",
  emailCta: "Add",
  /** Not in the frames: the row's CTA once an address is on file. */
  emailChange: "Change",
  skip: "I'll do this later",
  emailTitle: "Add your email",
  emailFieldLabel: "Email",
  emailPlaceholder: "you@email.com",
  emailCtaSubmit: "Email me my invite",
  emailErrorMissing: "Almost! Just need your email",
  emailErrorInvalid: "That email doesn't look right",
  successTitle: "Thanks for adding your email!",
  successBody: "We'll send you an invitation as soon as your spot becomes available.",
  successCta: "Back to dashboard",
} as const

/** Shared by both verify flows. */
export const VERIFY_SHARED = {
  privacyBanner:
    "Your wallet address remains only on your device. We cannot access it or connect it to your X handle.",
  walletCta: "Connect your mobile wallet",
  walletHelper: "Use WalletConnect, Rainbow, or MetaMask",
  or: "or",
  addressLabelEmpty: "Find the address you used",
  addressLabelFilled: "Which address did you use?",
  addressPlaceholder: "Paste your wallet address",
  paste: "Paste",
  roleNotFound: "Role not found.",
  addressClaimed: "This address has already been claimed",
  oneRoleFound: "We found one role 🎉",
  twoRolesFound: "We found two roles 🎉",
  signCta: "Sign to verify",
  signing: "Confirm the signature in your wallet...",
  errorTitle: "Something went wrong",
  errorBody: "We failed to verify the signature. Try again shortly.",
  errorCta: "Close",
  claimedTitle: "This address has already been claimed",
  claimedBody: "Please try verifying using a different address.",
  claimedCta: "Try another address",
  backToDashboard: "Back to dashboard",
} as const

/**
 * The two signature-helper variants are intentionally different and must not be unified:
 * `walletPicker` is shown while choosing a wallet, `signActive` only once "Sign to verify"
 * is available. They differ in their final clause.
 */
export const SIGNATURE_HELPER = {
  walletPicker:
    "You'll sign a message to prove the wallet is yours, no gas, no transaction, and we can never move your funds. The signature is checked in ZK, so your address is never linked to your handle because we never see it.",
  signActive:
    "You'll sign a message to prove the wallet is yours, no gas, no transaction, and we can never move your funds. The signature is checked in ZK, so your address is never linked to your handle and we never see it.",
} as const

export interface VerifyFlowCopy {
  title: string
  subtext: string
  /** How the role is named in a lookup result. */
  roleTag: string
  /** How the role is named on its Queue Actions row, which drops the "$". */
  rowLabel: string
  /** The row's status subtext. */
  reward: string
  /** Decorative chip beside the artwork; only one flow has one. */
  chipReward?: string
  successTitle: string
  successBody: string
}

/**
 * Everything that differs between the verify flows. Keyed by role, so adding one is a compile
 * error here rather than a silently-wrong branch at each use site.
 */
export const VERIFY_FLOWS: Record<RoleId, VerifyFlowCopy> = {
  pastZkMoney: {
    title: "Past zk.money user",
    subtext: "Sign with the wallet address you used on zk.money",
    roleTag: "Past zk.money user",
    rowLabel: "Past zk.money user",
    // Past zk.money users are prioritised over the other verification type, so this row alone
    // advertises early access rather than a queue jump.
    reward: "Early access",
    successTitle: "Welcome back zk.money friend!",
    successBody: "You've unlocked Early access. Watch for your invitation soon.",
  },
  aztecSale: {
    title: "$AZTEC sale participant",
    subtext: "Sign with the wallet you used on the $AZTEC token sale",
    roleTag: "$AZTEC sale participant",
    rowLabel: "Aztec sale participant",
    reward: "Queue jump",
    chipReward: "Jump queue",
    successTitle: "You verified as an Aztec contributor!",
    successBody: "You've jumped the queue. Watch for your invitation soon.",
  },
}

/** Labels for the two Queue Actions rows that are not role verifications. */
export const ROW_LABELS = {
  shareTag: "Share your @tag",
  invite: "Invite friends",
} as const

/** Fills `{name}` placeholders in the strings above. */
export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key) =>
    key in values ? String(values[key]) : match,
  )
}
