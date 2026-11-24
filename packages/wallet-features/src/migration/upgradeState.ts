/**
 * - `checking`: what the account holds on old versions, or whether it must upgrade, is not known yet.
 * - `offered`: there is something to move, or the account's registration to update, and no run.
 * - `finishing`: the account's registration is current but not yet active here, with no run here.
 * - `running` / `stopped`: a run is going, or waits for the user.
 * - `failed`: a check of the old versions failed; trying again checks once more.
 */
export type UpgradeState =
  | "none"
  | "checking"
  | "offered"
  | "finishing"
  | "running"
  | "stopped"
  | "failed"
