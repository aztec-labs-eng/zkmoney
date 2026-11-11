/**
 * Reaches the migration dialog from outside `MigrationDetectionMount`: a request to open it, and
 * where the account's upgrade stands, which the mount derives and nothing persists. Both are
 * memory **Stores** on the **Page**.
 */
import { useStore, type MetadataMigrationPhase, type Store } from "@obsidion/front-core"
import { useSession } from "../../session/session"
import type { WalletAction } from "../actionGate"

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

export interface UpgradeStatus {
  state: UpgradeState
  /** Where a running or stopped run stands. */
  phase?: MetadataMigrationPhase
  /** The upgrade also updates the account's registration for this version. */
  registration: boolean
  /** The run stops if the app closes now. */
  keepOpen?: boolean
}

/**
 * What asked for the dialog, when it should show that first: the residuals row lists what is left;
 * an action waits on the upgrade, and `then` starts it once the account turns out not to need one.
 */
export type MigrationDialogReason = "residuals" | { action: WalletAction; then?: () => void }

/** The latest request to open the dialog; `count` changes on each. */
export interface MigrationDialogRequest {
  count: number
  reason?: MigrationDialogReason
}

/** Opens the dialog, even after the session's "Later". */
export function openMigrationDialog(
  dialog: Store<MigrationDialogRequest>,
  reason?: MigrationDialogReason,
): void {
  dialog.set({ count: dialog.get().count + 1, reason })
}

export function setUpgradeStatus(status: Store<UpgradeStatus>, next: UpgradeStatus): void {
  const now = status.get()
  if (
    now.state !== next.state ||
    now.phase !== next.phase ||
    now.registration !== next.registration ||
    now.keepOpen !== next.keepOpen
  ) {
    status.set(next)
  }
}

export const useUpgradeStatus = (): UpgradeStatus => useStore(useSession().page.upgradeStatus)
