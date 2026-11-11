// Proposed copy, pending review: the dev build's stand-in for a browser's passkey sheet.
export default {
  badge: "Virtual passkey",
  createTitle: "Create a passkey for {rpId}",
  getTitle: "Use your passkey for {rpId}",
  noneTitle: "No passkey for {rpId}",
  none: "This browser's virtual passkey holds none for this site.",
  passkey: "Passkey",
  createRoute: "Save it on",
  getRoute: "Use it from",
  routes: {
    "client-device": "This device",
    "hybrid": "A phone or tablet",
    "security-key": "A security key",
  },
  provider: "Saved in",
  providers: {
    gpm: "Google Password Manager",
    icloud: "iCloud Keychain",
    unnamed: "Unnamed, as iCloud on an iPhone",
  },
  cancel: "Cancel",
  continue: "Continue",
  note: "Development builds only. The key is kept in this browser's localStorage.",
} as const
