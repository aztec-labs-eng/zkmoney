import { warpChainTo } from "@obsidion/web-wallet/e2e/support/chain"

/**
 * An idle sandbox chain is behind wall clock, and the web wallet's registration compares the
 * claim's chain-time deadline against `Date.now()`. One block pulls it up to now.
 */
export default async function globalSetup() {
  await warpChainTo(Math.floor(Date.now() / 1000))
}
