export const copy = {
  nav: { wallet: "Wallet", activity: "Activity" },
  openMenu: "Open menu",
  scan: "Scan QR code",
  closeMenu: "Close menu",
  settings: "Settings",
  logOut: "Log out",
  /** Stops greeting the remembered account at launch. */
  forget: (tag: string) => `Forget @${tag}`,
  logOutConfirm: { title: "Log out of zk.money?", cancel: "Cancel" },
  /** The pill at the top of every page while the demo runs. */
  demo: "Demo",
  /** The menu's item in the demo, in place of Log out and Forget. */
  leaveDemo: "Leave the demo",
}
