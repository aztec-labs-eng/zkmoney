export default {
  ready: {
    title: "Your passkey is ready",
    protection: "Protection",
    addBackup: "Add a backup passkey",
    addMoney: "Add money",
    withoutBackup: "Continue without a backup",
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
  },
  backup: {
    title: "Add a backup passkey",
    leadKey: "Save it on another device, so losing your security key never locks you out.",
    leadManager:
      "Save it somewhere other than {manager}, so losing access to it never locks you out.",
    // Proposed copy, pending review.
    leadDevice: "Save it on another device, so losing this one never locks you out.",
    createdOnKey: "Sign-up passkey created on your security key",
    // Proposed copy, pending review.
    createdIn: "Sign-up passkey saved in {manager}",
    created: "Sign-up passkey created",
    refusedTitle: "Your backup landed in {manager}",
    refusedTitleUnnamed: "Your backup landed in the same place",
    refusedBody: "That's where your sign-up passkey already is. Pick somewhere else.",
    // Settings' words for a credential id longer than a backup key carries, moved verbatim.
    tooLong:
      "This passkey can't be a backup: its credential id is longer than the account can store. Cancel and use another passkey.",
    anotherKey: "Another security key",
    add: "Add backup passkey",
    skip: "Skip for now",
    later: "Adding a backup later moves your account to a new address.",
  },
  accountReady: {
    title: "Your account is ready",
    lead: "Either passkey opens your wallet. If you lose one, use the other.",
    onAccount: "On this account",
    signup: "Sign-up passkey",
    backup: "Backup passkey",
  },
} as const
