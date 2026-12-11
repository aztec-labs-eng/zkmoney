/**
 * The passkey refusal card's words. `cards` holds each row's title, and its own body where the row
 * has one, under the card's key: a refusal's code, or the name a flow writes.
 */
export default {
  cards: {
    // Named for both routes: a refusal is raised after the ceremony, where the browser's answer
    // about reaching a phone is no longer at hand, and both routes are open on every laptop.
    "passkey.relatedOrigin": { title: "Passkeys unavailable on this site" },
    "passkey.phoneRequired": { title: "Use your phone or a security key" },
    "passkey.localPasskeyRequired": { title: "Use this phone or a security key" },
    "passkey.securityKeyRequired": { title: "Keep using the same security key" },
    "passkey.deviceBound": { title: "This passkey can't be backed up" },
    "passkey.creationIncomplete": { title: "This browser couldn't finish" },
    "passkey.noPrf": { title: "Try a different passkey manager" },
    "passkey.securityKeyNoPrf": { title: "This device can't use that security key" },
    "passkey.singleSalt": { title: "Try a different passkey manager" },
    "passkey.providerUnsupported": { title: "That passkey provider isn't supported" },
    "passkey.laptopRefused": { title: "Save the passkey somewhere else" },
    "passkey.phoneUnreachable": { title: "Update this browser, or use Chrome" },
    "passkey.noWallet": { title: "No wallet for this passkey" },
    "passkey.credentialRotated": { title: "This passkey's key changed" },
    "passkey.ambiguous": { title: "Can't tell which wallet to open" },
    "NotSupportedError": {
      title: "This browser couldn't use a passkey",
      message:
        "If you opened this link inside another app, open it in your device's browser instead.",
    },
    "InAppBrowser": {
      title: "This browser couldn't use a passkey",
      message:
        "If you opened this link inside another app, open it in your device's browser instead.",
    },
    // Proposed copy, pending review: an iOS browser with no platform authenticator.
    "NoPlatformAuthenticator": {
      title: "This browser couldn't use a passkey",
      message:
        "If you opened this link inside another app, open it in Safari instead. Otherwise, set a passcode for this device in Settings, then try again.",
    },
    "passkey.claimMismatch": { title: "This passkey opens a different account" },
    "NotAllowedError": { title: "The passkey prompt was closed" },
    // The screen writes the bodies of the by-tag cards: they name the tag and the device.
    "PasskeyNotOfferedError": { title: "Your passkey wasn't offered" },
    "NoPasskeyRecordedError": { title: "No passkey recorded for this tag" },
    "PasskeyNotOnDeviceError": { title: "Passkey not on this device" },
    "PasskeyKeyMismatchError": { title: "This passkey doesn't open this tag" },
    "RegistryUnanchoredError": { title: "Couldn't confirm this tag's record" },
    "NotReproducedHereError": { title: "That didn't open your wallet" },
    "DifferentPasskeyError": { title: "This passkey opens a different account" },
    "InconclusiveError": { title: "Couldn't confirm this passkey" },
    "passkey.envelopeUnopened": { title: "Couldn't open the wallet with this passkey" },
    "passkey.setUnread": {
      title: "Sign in with your @tag",
      message:
        "This passkey's account has more passkeys than this sign-in could read. Type your @tag to sign in with it.",
    },
    "GrantedRegistrationError": {
      title: "You're through the queue",
      message:
        "Your turn came up and your tag is held for you. Pick it back up below to finish signing up. A wallet needs its tag before it can send or deposit.",
    },
    // No body: the screen writes it, naming the reserved tag.
    "ReservedRegistrationError": { title: "Your signup didn't finish" },
  },
  fallback: { title: "Couldn't use this passkey" },
  /** A record mismatch's card, by its verdict. */
  mismatch: {
    "wrong-key": {
      title: "This computer is returning the wrong key",
      message:
        "This computer's copy of your passkey is returning the wrong key, a known Apple bug on some macOS versions. Your wallet is fine. Choose Show passkeys, then in the browser's prompt pick your phone (scan the QR code with it) or a security key.",
    },
    "not-reproduced": { title: "That didn't open your wallet" },
  },
  /** The certain wrong key on a Mac, whose card leads with the phone. */
  macWrongKey: {
    title: "This computer is returning the wrong key",
    message:
      "This Mac's copy of your passkey is returning the wrong key, a known Apple bug on some macOS versions. Your wallet is fine. Use your phone this time and scan the QR code with it. After that, you stay signed in until you sign out or this browser clears its data.",
  },
  tryAgain: "Try again",
  /** The likely reasons a prompt offered nothing, most likely first. */
  causes: {
    heading: "What could have gone wrong?",
    synced: {
      title: "It hasn't synced yet",
      detail:
        "A passkey made minutes ago on another device can take a few minutes to arrive. Wait, then go back and try again.",
    },
    unseen: {
      title: "This browser can't see it",
      phone: "If your password manager shows it, open zk.money in your default browser.",
      laptop: "Go back and choose Show passkeys, then pick the phone that holds it.",
    },
    otherTag: {
      title: "It's a different tag",
      detail: "Go back and check the tag, or sign in on the device you registered on.",
    },
  },
  report: { link: "Report this issue", title: "Passkey refused: {name}" },
} as const
