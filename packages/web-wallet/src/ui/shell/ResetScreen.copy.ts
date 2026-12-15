export default {
  kinds: {
    files: "Wallet files",
    databases: "Browser databases",
    localStorage: "Sign-in and settings",
    sessionStorage: "This tab's data",
  },
  reasons: {
    busy: "in use by another tab",
    pending: "will be removed when other tabs close",
    unavailable: "blocked by this browser",
  },
  leftover: "{kind}: {reason}",
  left: {
    title: "Some data couldn't be cleared",
    closeTabs: "Close other zk.money tabs and windows, then try again.",
    continue: "Continue",
    tryAgain: "Try again",
  },
  confirm: {
    title: "Clear this browser's wallet data?",
    body: "This signs every account out of zk.money on this browser and deletes its local data: contacts, activity, and anything still pending, like a tag registration or a deposit. Some of it may not come back. Your passkey and everything on chain stay as they are.",
    closeTabs: "Close any other zk.money tabs or windows first.",
    cancel: "Cancel",
    clear: "Clear data",
  },
} as const
