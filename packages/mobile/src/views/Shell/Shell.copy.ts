export const copy = {
  nav: { wallet: "Wallet", activity: "Activity" },
  openMenu: "Open menu",
  /** A guest's account button, which brings back the way in's sheet. */
  logIn: "Log in",
  scan: "Scan QR code",
  closeMenu: "Close menu",
  settings: "Settings",
  logOut: "Log out",
  /** Stops greeting the remembered account at launch. */
  forget: (tag: string) => `Forget @${tag}`,
  logOutConfirm: { title: "Log out of zk.money?", cancel: "Cancel" },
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
  /** The pill at the top of every page while the demo runs. */
  demo: "Demo",
  /** The menu's item in the demo, in place of Log out and Forget. */
  leaveDemo: "Leave the demo",
}
