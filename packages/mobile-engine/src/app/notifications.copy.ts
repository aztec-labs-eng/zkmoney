// Proposed copy, pending review: a key's add in the bell, named for the key it adds. The web's words
// say "backup" for every add and send the person to its Passkeys sheet.
export const copy = {
  phoneKey: {
    live: "Adding your phone key",
    you: "Finish adding your phone key",
    protectedDescription: "Your phone key is added",
    stopped: "Phone key not added",
    attention: "Your phone key needs attention",
  },
  backupPasskey: {
    live: "Adding your backup passkey",
    you: "Finish adding your backup passkey",
    protectedDescription: "Your backup passkey is added",
    stopped: "Backup passkey not added",
    attention: "Your backup passkey needs attention",
  },
  stoppedDescription: "See why in Account protection",
  attentionDescription: "Continue in Account protection",
  /**
   * Proposed copy, pending review: the daily digest's notification, its parts joined with " · ".
   * The native job fills `{count}` and `{amount}` and leaves out a part with nothing to tell.
   */
  digest: {
    title: "Your day on zk.money",
    received: "Payments in: {count}",
    sent: "Payments out: {count}",
    earned: "Savings earned {amount}",
  },
}
