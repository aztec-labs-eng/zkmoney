// Campaign copy, verbatim from ULT-560 and sub-issues ULT-562..566. Diff this file against the
// tickets to review strings without reading components. Privacy claims await sign-off (ULT-461)
// and are swappable here without touching layout.

export const landing = {
  headline: "Private payments on Ethereum",
  subhead: "Send and receive funds onchain without getting exposed.",
  badgeLabel: "Early access",
  badgeStatus: "EARLY ACCESS",
  badgeStatusOpen: "OPEN",
  joinedCounter: (n: string) => `✓ ${n} joined in the last 24 hours`,
  cta: "Join waitlist with",
  microcopy: "We only collect your X handle and no other data",
  callouts: [
    { title: "Claim your @tag", body: "Your X handle becomes your payment address" },
    { title: "Jump the queue", body: "Share your tag or invite friends to move up the waitlist" },
    { title: "Early access", body: "Verify as a past zk.money user to unlock early access" },
  ],
}

export const verified = {
  position: (n: string) => `Position #${n}`,
  headline: "You're on the list!",
  subhead: (tag: string) => `'${tag}.zk.money' is now your private payments tag.`,
  cardTitle: "I joined zk.money",
  cardPill: "Join the zk.money waitlist",
  cardCaption: (username: string) => `From invite.zk.money/?${username}`,
  prompt: "Jump the queue by sharing your @tag on X",
  cta: "Share on",
  skip: "Skip",
}

// Pre-filled X post draft (ULT-560 Screen 2 / ULT-565). The share card rides along as the invite
// link's OG image — X's web intent cannot attach media.
export const xPostDraft =
  "No one should see what I spend my money on. Now, no one can. Public tags... private everything else. Powered by zk.money."

export const queue = {
  positionLabel: "QUEUE POSITION",
  position: (n: string) => `#${n}`,
  delta: (n: string) => `▲ You moved up +${n} spots today!`,
  estimatedWaitPrefix: "Estimated wait: ",
  estimatedWait: (days: number) => `~${days} days`,
  sectionHeader: "Additional ways to earn early access",
  rows: {
    pastUser: { title: "Past zk.money user", subtext: "Early access", cta: "Verify" },
    aztecSale: { title: "Aztec sale participant", subtext: "Queue jump", cta: "Verify" },
    shareTag: { title: "Share your @tag", subtext: "Queue jump", cta: "Share" },
    invite: { title: "Invite friends", subtext: "Queue jump", cta: "Invite" },
  },
  verifiedLabel: "✓ Verified",
  completedLabel: "✓ Completed",
  joinedLabel: (n: number) => `✓ ${n} joined`,
  notifyFooter: "Get notified when you're off the waitlist",
}

export const youreIn = {
  positionLabel: "QUEUE POSITION",
  headline: "You're in!",
  subhead: "Access unlocked",
  cta: "Launch app",
}

// ULT-562
export const notifications = {
  title: "How should we reach out when you are off the waitlist?",
  pushLabel: "Push notifications",
  pushCta: "Enable",
  emailLabel: "Email",
  emailCta: "Add",
  later: "I'll do this later",
  emailTitle: "Add your email",
  emailFieldLabel: "Email",
  emailPlaceholder: "you@email.com",
  emailSubmit: "Email me my invite",
  emailInvalid: "That email doesn't look right",
  emailEmpty: "Almost! Just need your email",
  thanksTitle: "Thanks for adding your email!",
  thanksBody: "We'll send you an invitation as soon as your spot becomes available.",
  backToDashboard: "Back to dashboard",
}

// ULT-563 / ULT-564. The two signature-helper variants are intentionally different (confirmed
// Maria, 4 Aug) — do not unify them.
export const verify = {
  pastUser: {
    title: "Past zk.money user",
    subtext: "Sign with the wallet address you used on zk.money",
    chipTitle: "Past zk.money user",
    chipSubtext: "Early access",
    successTitle: "Welcome back zk.money friend!",
    successBody: "You've unlocked Early access. Watch for your invitation soon.",
  },
  aztecSale: {
    title: "$AZTEC sale participant",
    subtext: "Sign with the wallet you used on the $AZTEC token sale",
    chipTitle: "$AZTEC sale participant",
    chipSubtext: "Jump queue",
    successTitle: "You verified as an Aztec contributor!",
    successBody: "You've jumped the queue. Watch for your invitation soon.",
  },
  privacyBanner:
    "Your wallet address remains only on your device.\nWe cannot access it or connect it to your X handle.",
  walletCta: "Connect your mobile wallet",
  walletHelper: "Use WalletConnect, Rainbow, or MetaMask",
  walletListLabel: "Connect your mobile wallet",
  signatureHelperWalletPicker:
    "You'll sign a message to prove the wallet is yours, no gas, no transaction, and we can never move your funds. The signature is checked in ZK, so your address is never linked to your handle because we never see it.",
  signatureHelperSignActive:
    "You'll sign a message to prove the wallet is yours, no gas, no transaction, and we can never move your funds. The signature is checked in ZK, so your address is never linked to your handle and we never see it.",
  addressLabelEmpty: "Find the address you used",
  addressLabelFilled: "Which address did you use?",
  addressPlaceholder: "Paste your wallet address",
  paste: "Paste",
  roleNotFound: "Role not found",
  oneRoleFound: "We found one role 🎉",
  twoRolesFound: "We found two roles 🎉",
  roleTagPastUser: "Past zk.money user",
  roleTagAztecSale: "$AZTEC sale participant",
  signCta: "Sign to verify",
  signing: "Confirm the signature in your wallet...",
  errorTitle: "Something went wrong",
  errorBody: "We failed to verify the signature. Try again shortly.",
  errorClose: "Close",
  claimedTitle: "This address has already been claimed",
  claimedBody: "Please try verifying using a different address.",
  claimedCta: "Try another address",
  claimedInline: "This address has already been claimed",
  backToDashboard: "Back to dashboard",
}

// ULT-565
export const shareTag = {
  badge: "Queue jump",
  title: "Share your @tag on X",
  subtext: "Show your support for private payments by sharing your @tag.",
  cta: "Share on",
  helper:
    "Your X handle is your payment tag 'handle.zk.money' instead of a complex 0x address. Your balance and history stay private.",
  successCaption: "▲ Moved up the queue!",
  successTitle: "You're getting closer to access!",
  successBody: "Every friend who joins using your link moves you up one spot.",
  backToDashboard: "Back to dashboard",
}

// ULT-566
export const invite = {
  badge: "Queue jump",
  title: "Invite friends",
  subtext: "Show your support for private payments by sharing your invitation.",
  chipTitle: "Invite friends",
  chipSubtext: "Queue jump each",
  fieldLabel: "Referral link",
  copyCta: "Copy link",
  copiedCta: "✓ Copied!",
  shareCta: "Share",
  sheetTitle: "Share",
  platforms: ["X.com", "Telegram", "WhatsApp", "Signal", "Discord", "Reddit"] as const,
  inviteMessage: (link: string) =>
    `No one should see what I spend my money on. Now, no one can. Public tags... private everything else.\nJoin the waitlist for private payments: ${link}`,
}

export const referralLink = (username: string) => `invite.zk.money/?${username}`
