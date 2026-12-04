export default {
  diagnosis: {
    unanchored:
      "This passkey is on @{tag}'s account, but its record couldn't be confirmed yet. Try again.",
    notReproducedHere:
      "This passkey is listed for @{tag}, but this attempt didn't open its wallet. Go back, then choose Show passkeys to use your phone or a security key.",
    differentPasskey:
      "This isn't a passkey on @{tag}'s account. Go back and check the tag, or choose Show passkeys to pick one of @{tag}'s passkeys.",
    inconclusive:
      "Couldn't confirm which passkey this is. @{tag}'s account has more passkeys than we can read. Go back, then choose Show passkeys to use your phone or a security key.",
  },
  network: "Couldn't check this passkey against the network. Try again.",
  reserved:
    "@{tag} is reserved for this passkey, but the signup that claims it never finished, so there is no wallet to open yet. Pick it back up to finish.",
  unanchored:
    "This passkey matches @{tag}'s account, but its record couldn't be confirmed. Try again.",
  keyMismatch:
    "This passkey doesn't belong to @{tag}. Check the tag, or choose Show passkeys to use your phone or security key.",
  grantMismatch:
    "This passkey can't continue @{tag}'s signup. Go back and choose the passkey you started signing up with.",
  notOffered: "No passkey was picked. Go back and choose your zk.money passkey.",
  notOnDevice: "This device was asked for @{tag}'s passkey by name and didn't offer it.",
  tagNotReserved: "Couldn't match that tag. @{tag} isn't the tag this passkey reserved.",
  tagUnmatched: "Couldn't match that tag. Try again.",
  tagUnmatchedDetail: "Couldn't match that tag. {message}",
  finishFailed: "Couldn't finish signing in. Try again.",
  showPasskeys: "Show passkeys",
  typeTag: "Type your @tag",
  continueSignup: "Continue signing up",
  back: "Back",
  otherTag: "Use another @tag",
  cancel: "Cancel sign-in",
  paymentWaiting: "Your payment is waiting to be claimed.",
  connectWaiting: "Once you're in, you can add the contact someone shared with you.",
  signingInPasskey: "Signing in with passkey…",
  signingIn: "Signing in…",
} as const
