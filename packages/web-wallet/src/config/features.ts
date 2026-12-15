import { parseCardConfig } from "@obsidion/wallet-features/card/cardConfig"

/**
 * Feature switches. Those read from the build environment default to off and are turned on with the
 * string "true", the convention the other VITE_ flags follow.
 */

/** E2e-only: a new payment link's grace window in seconds (`VITE_E2E_PAYLINK_GRACE_SECONDS`); unset keeps the default. */
export const e2ePaylinkGraceSeconds = import.meta.env.VITE_E2E_PAYLINK_GRACE_SECONDS as
  | string
  | undefined

/**
 * The sdk's `[Perf][ProveTx]` console line per transaction (`VITE_PROVE_TX_PERF_LOGS`): request
 * build, simulation, app and kernel witness, proof and total times, for reading a device's proving
 * from its console. Off by default.
 */
export const proveTxPerfLogsEnabled = import.meta.env.VITE_PROVE_TX_PERF_LOGS === "true"

/**
 * Short links on the zk.money apex (`VITE_ZK_MONEY_LINK_HOST`): `zk.money/p#…` and
 * `zk.money/r#…`. Off until the apex routes those paths to the wallet; off, short links use
 * this deploy's own origin.
 */
export const zkMoneyLinkHostEnabled = import.meta.env.VITE_ZK_MONEY_LINK_HOST === "true"

/** Shows the ether.fi entry on the withdraw landing; set to false to hide it. */
export const etherfiEntryShown = false

/**
 * The Card tab's settings (`VITE_CARD_*`). Off by default: `VITE_CARD_ENABLED=true` shows the tab.
 * Only this small parse loads with the shell. The card screens and clients load when a user opens
 * the tab.
 */
export const cardConfig = parseCardConfig(import.meta.env)
