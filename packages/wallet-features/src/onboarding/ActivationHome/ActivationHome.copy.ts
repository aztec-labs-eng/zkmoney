export default {
  titles: {
    passkey: "Set up your account",
    deposit: "Deposit funds",
  },
  tagPitch: "Set up your account, then deposit, to use private payments.",
  tagPitchOne: "Complete this step to use private payments.",
  passkeyPitch: "No password, syncs across your devices.",
  depositPitch: "Activate your account with a {amount} deposit.",
  back: "Back",
  welcome: "Hi, you’re",
  tag: "@{tag}",
  stepOf: "Step {step} of {count}",
  rerollLabel: "Swap @{tag} for another random tag",
  reroll: "Shuffle tag",
  chooseOwnFree: "Choose your own for free",
  chooseOwnPaid: "Choose your own · {price}",
  // Proposed copy, pending review: a past user's free tag is picked, so another costs the price.
  addPasskey: "Add passkey",
  // Proposed copy, pending review: the backup row before a backup exists, and its button.
  backupMissing: "Not added",
  addBackup: "Add backup",
  // Proposed copy, pending review: the backup was made for a tag the account no longer claims, so a
  // new device can't find the wallet by it; before the claim, Add backup makes it again.
  backupStale: "Made for @{old}. Add it again for @{tag}.",
  // Proposed copy, pending review: the same, once the account claims its tag.
  backupStaleClaimed: "Made for @{old}, so it can't find @{tag} on a new device.",
  pastUser: {
    verifiedTitle: "Verified as past zk.money user",
    title: "Used zk.money before?",
    verifiedBody: "Welcome back old friend, activate your account to use private payments.",
    body: "Verify your old wallet and choose your own tag for free.",
    checking: "Checking…",
    verify: "Verify",
  },
  depositProgress:
    "{seen} of {total} received. Deposit at least {remaining} more to activate your account.",
  activate: "Activate account",
  deposit: "Deposit {amount}",
  claimFree: "Claim for free",
  makeDeposit: "Make my deposit {price}",
} as const
