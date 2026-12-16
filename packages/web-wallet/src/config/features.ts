import { parseCardConfig } from "@obsidion/wallet-features/flows/card/cardConfig"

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
 * The Card System's addresses (`VITE_CARD_CONFIG`, JSON: see `parseCardConfig`). With none, the card
 * tab is off. With `fakeRainUrl` in it, a test environment shows the test panel, which creates
 * provider events only (NFR-40).
 */
export const cardConfig = parseCardConfig(import.meta.env.VITE_CARD_CONFIG as string | undefined)
