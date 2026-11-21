export const copy = {
  nav: { wallet: "Wallet", activity: "Activity" },
  openMenu: "Open menu",
  closeMenu: "Close menu",
  logOut: "Log out",
  /** Stops greeting the remembered account at launch. */
  forget: (tag: string) => `Forget @${tag}`,
  logOutConfirm: { title: "Log out of zk.money?", cancel: "Cancel" },
}
