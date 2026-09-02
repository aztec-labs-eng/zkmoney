import { warpChainTo } from "./chain"

/**
 * A sandbox chain only moves its clock when a block is mined, so one that has been sitting idle is
 * behind wall clock by however long it sat. Registration then opens already dead: the claim's
 * deadline is chain time, and the wizard compares it against `Date.now()` — the wizard lands on
 * "Reservation expired" before a deposit could possibly arrive.
 *
 * Pulling the chain up to now costs one block and makes a run independent of how long the sandbox
 * has been up. A fresh sandbox (CI) is already there, so this is a no-op.
 */
export default async function globalSetup() {
  await warpChainTo(Math.floor(Date.now() / 1000))
}
