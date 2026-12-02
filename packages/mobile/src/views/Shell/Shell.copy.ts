import type { LogOutStops } from "../../logic/signOut/signOut"

export const copy = {
  nav: { wallet: "Wallet" },
  openMenu: "Open menu",
  /** A guest's account button, which brings back the way in's sheet. */
  logIn: "Log in",
  scan: "Scan QR code",
  settings: "Settings",
  logOut: "Log out",
  logOutConfirm: { title: "Log out of zk.money?", cancel: "Cancel" },
  /** What VoiceOver and TalkBack say over the screen while the page signs the account out. */
  loggingOut: "Logging out",
  /** Over the reason the page could not be asked to sign out. */
  logOutFailed: "Couldn't log out",
  /** Where the app's words for a failure don't fit a log out. */
  logOutByCode: {
    // Proposed copy, pending review: the page went away before it signed the account out.
    "wallet.lost": "zk.money restarted before it could log you out. Try again.",
  },
  /** The log out question once the account's @tag stopped registering: logging out loses it. */
  logOutLost: {
    title: "Log out and lose this account?",
    body: (tag?: string) =>
      `${
        tag ? `@${tag}` : "Your @tag"
      } didn't register, so your passkey can't log you back in. Logging out deletes this account from this phone.`,
  },
  /** In place of the log out question while the account's @tag registers. */
  logOutHeld: {
    title: "Don't log out yet",
    body: (tag?: string) =>
      `Your passkey can log you back in only once ${
        tag ? `@${tag}` : "your @tag"
      } registers with your first deposit.`,
    ok: "OK",
  },
  /** In place of the log out question while the page still proves or sends a payment. */
  logOutWait: {
    title: "Wait for your payment",
    body: ({ kind, amount, tag }: LogOutStops) => {
      switch (kind) {
        case "send":
          return tag
            ? `Your ${amount} payment to @${tag} is still being sent. Log out once it's sent.`
            : `Your ${amount} payment is still being sent. Log out once it's sent.`
        case "withdraw":
          return `Your ${amount} withdrawal is still being sent. Log out once it's sent.`
        case "createPaylink":
          return `Your ${amount} paylink is still being created. Log out once it's ready.`
        case "cancelPaylink":
          return `Your ${amount} paylink is still being cancelled. Log out once it's cancelled.`
      }
    },
    ok: "OK",
  },
  /** The pill at the top of every page while the demo runs. */
  demo: "Demo",
  /** The menu's item in the demo, in place of Log out. */
  leaveDemo: "Leave the demo",
}
