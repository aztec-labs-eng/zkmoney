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
}
