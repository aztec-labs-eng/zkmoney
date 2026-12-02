export default {
  /** The protection card's title in the ready steps' list. */
  protection: "Account protection",
  // Proposed copy, pending review: the passkey-ready card was redrawn, and every string under
  // `ready` is new or reworded.
  ready: {
    title: "Your passkey is ready",
    signup: "Sign-up passkey",
    backup: "Backup passkey",
    backupFree: "Free now during setup.\nAdding it later has a fee.",
    add: "Add",
    // Proposed copy, pending review: a restarted signup brings back the backup it first added.
    useExisting: "Use existing backup",
    goodBackup: "If you lose access to {manager}, a backup passkey still opens your wallet.",
    // Proposed copy, pending review: a synced passkey whose manager the browser didn't name.
    goodBackupUnknown:
      "If you lose access to your password manager, a backup passkey still opens your wallet.",
    poorKey:
      "Your only passkey is on this security key. Lose it and you lose your account and your money.",
  },
  passkey: {
    securityKey: "Security key",
    securityKeyDetail: "This key only",
    // Proposed copy, pending review: a device-bound passkey that isn't a security key.
    thisDevice: "This device",
    thisDeviceDetail: "This device only",
    // Proposed copy, pending review: a synced passkey whose manager the browser didn't name.
    manager: "Password manager",
    synced: "Syncs to your devices",
    apple: "Syncs to your Apple devices",
    // Proposed copy, pending review: a passkey nothing recorded places, such as a restored one.
    unknown: "Passkey",
  },
  backup: {
    /** After the tag in the phone sheet's pill. */
    domain: ".zk.money",
    leadKey: "Save it on another device, so losing your security key never locks you out.",
    leadManager:
      "Save it somewhere other than {manager}, so losing access to it never locks you out.",
    // Proposed copy, pending review.
    leadDevice: "Save it on another device, so losing this one never locks you out.",
    refusedTitle: "Your backup landed in {manager}",
    refusedTitleUnnamed: "Your backup landed in the same place",
    refusedBody: "That's where your sign-up passkey already is. Pick somewhere else.",
    // Proposed copy, pending review.
    tooLong:
      "This passkey can't be a backup for your account. Pick another place, or skip for now.",
    anotherKey: "Another security key",
    createTitle: "Create your backup passkey",
    add: "Add backup passkey",
    // Proposed copy, pending review: the refusal card's way back to the picker.
    chooseAnother: "Choose another",
  },
  accountReady: {
    title: "Your account is ready",
    lead: "Either passkey opens your wallet. If you lose one, use the other.",
    signup: "Sign-up passkey",
    backup: "Backup passkey",
  },
} as const
