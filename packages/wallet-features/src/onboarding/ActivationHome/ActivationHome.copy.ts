export default {
  titles: {
    // Proposed copy, pending review: reworded from "Save your account".
    passkey: "Set up your account",
    deposit: "Add money",
  },
  // Proposed copy, pending review: reworded from "Save your account, then deposit, …".
  tagPitch: "Set up your account and add money to start making private payments.",
  tagPitchOne: "Complete this step to use private payments.",
  passkeyPitch: "No password, syncs across your devices.",
  depositPitch: "Activate your account with a {amount} deposit.",
  logOut: "Log out",
  /** The theme control names the theme it switches to. */
  theme: {
    light: "Switch to light theme",
    dark: "Switch to dark theme",
  },
  welcome: "Hi, you’re",
  tag: "@{tag}",
  stepOf: "Step {step} of {count}",
  rerollLabel: "Swap @{tag} for another random tag",
  reroll: "Shuffle tag",
  chooseOwnFree: "Choose your own for free",
  chooseOwnPaid: "Choose your own · {price}",
  addPasskey: "Add passkey",
  // Proposed copy, pending review: the backup row before a backup exists, and its button.
  backupMissing: "Not added",
  addBackup: "Add backup",
  // Proposed copy, pending review: the backup row after the claim, when a backup waits for the
  // account to be active.
  backupLater: "You can add one once your account is active.",
  // Proposed copy, pending review: the backup was made for a tag the account no longer claims, so a
  // new device can't find the wallet by it; before the claim, Add backup makes it again.
  backupStale: "This backup was made for @{old}. Add it again for @{tag}.",
  // Proposed copy, pending review: the same, once the account claims its tag.
  backupStaleClaimed: "This backup was made for @{old}, so it can't open @{tag} on a new device.",
  pastUser: {
    verifiedTitle: "Verified as past zk.money user",
    title: "Used zk.money before?",
    // Proposed copy, pending review: reworded per the Content System's past-user line.
    verifiedBody: "Welcome back. Activate your account to use private payments.",
    body: "Verify your old wallet and choose your own tag for free.",
    checking: "Checking…",
    verify: "Verify",
  },
  depositProgress:
    "{seen} of {total} received. Deposit at least {remaining} more to activate your account.",
  // Proposed copy, pending review: the deposit step's button before a claim holds the tag.
  activate: "Activate account",
  deposit: "Deposit {amount}",
  claimFree: "Claim for free",
  makeDeposit: "Deposit {price}",
} as const
