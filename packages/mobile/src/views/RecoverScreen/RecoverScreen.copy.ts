import exit from "@obsidion/wallet-features/deposit/DepositExitModal/DepositExitModal.copy"

/** A stuck deposit's recovery page, in the web wallet's words. */
export const copy = {
  back: "Back",
  recover: { title: exit.title.recover },
  recovering: { title: exit.title.recover, lead: exit.stage.confirming },
  /** `{amount}` went back to `{target}`. */
  recovered: { title: exit.title.recovered, lead: exit.done.recovered },
  yourWallet: exit.done.yourWallet,
}
