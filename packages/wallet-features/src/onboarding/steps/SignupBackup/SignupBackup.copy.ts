export default {
  protection: "Account protection",
  ready: {
    title: "Your passkey is ready",
    signup: "Sign-up passkey",
    backup: "Backup passkey",
    backupFree: "Free now during setup.\nAdding it later has a fee.",
    add: "Add",
    useExisting: "Use existing backup",
    goodBackup: "If you lose access to {manager}, a backup passkey still opens your wallet.",
    goodBackupUnknown:
      "If you lose access to your password manager, a backup passkey still opens your wallet.",
    poorKey:
      "Your only passkey is on this security key. Lose it and you lose your account and your money.",
  },
  passkey: {
    securityKey: "Security key",
    securityKeyDetail: "This key only",
    thisDevice: "This device",
    thisDeviceDetail: "This device only",
    manager: "Password manager",
    synced: "Syncs to your devices",
    apple: "Syncs to your Apple devices",
    unknown: "Passkey",
  },
  backup: {
    domain: ".zk.money",
    leadKey: "Save it on another device, so losing your security key never locks you out.",
    leadManager:
      "Save it somewhere other than {manager}, so losing access to it never locks you out.",
    leadDevice: "Save it on another device, so losing this one never locks you out.",
    refusedTitle: "Your backup landed in {manager}",
    refusedTitleUnnamed: "Your backup landed in the same place",
    refusedBody: "That's where your sign-up passkey already is. Pick somewhere else.",
    tooLong:
      "This passkey can't be a backup for your account. Pick another place, or skip for now.",
    anotherKey: "Another security key",
    createTitle: "Create your backup passkey",
    add: "Add backup passkey",
    chooseAnother: "Choose another",
  },
  accountReady: {
    title: "Your account is ready",
    lead: "Either passkey opens your wallet. If you lose one, use the other.",
    signup: "Sign-up passkey",
    backup: "Backup passkey",
  },
} as const
