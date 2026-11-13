import type { EngineState } from "@obsidion/mobile-engine/protocol"

export const copy = {
  title: "zk.money",
  subtitle: "Wallet engine",
  wallet: {
    loading: "Starting…",
    ready: "Ready",
    failed: "Couldn't start",
  } satisfies Record<EngineState["wallet"], string>,
  /** By `WalletError` code. */
  failures: {
    "config.invalid": "The app's settings are wrong.",
    "wallet.notReady": "The wallet is still starting. Try again in a moment.",
  } as Record<string, string>,
  failureFallback: "Something went wrong.",
  retrying: "Trying again automatically.",
  notHosted: "The app can't run the wallet",
  rows: {
    network: "Network",
    rollup: "Rollup",
    identity: "Rollup check",
    store: "Wallet data",
    proving: "Proving",
    build: "Page built",
  },
  network: { sandbox: "Sandbox", testnet: "Testnet", mainnet: "Mainnet" } as Record<string, string>,
  identity: {
    l1: "Matches Ethereum",
    node: "Couldn't check on Ethereum",
  } satisfies Record<NonNullable<EngineState["identity"]>, string>,
  store: {
    opfs: "Saved on this phone",
    memory: "Not saved on this phone",
  } satisfies Record<NonNullable<EngineState["store"]>, string>,
  threads: { on: "Multi-threaded", off: "Single-threaded" },
  block: "Latest block",
  refresh: "Refresh",
  none: "—",
  /** What a screen reader says for `none`. */
  noneSpoken: "Not available",
}
