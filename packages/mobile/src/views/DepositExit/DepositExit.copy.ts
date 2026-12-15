import exit from "@obsidion/wallet-features/deposit/DepositExitModal/DepositExitModal.copy"

/** A stuck deposit's way back out, in the web wallet's words. */
export const copy = {
  connect: exit.connect,
  /** `{address}` is the connected wallet's. */
  recoverTo: exit.recoverTo,
  approve: exit.stage.recover.signing,
  /** `{tab}` is the name of a tab in the tab bar. */
  backTo: "Back to {tab}",
}
