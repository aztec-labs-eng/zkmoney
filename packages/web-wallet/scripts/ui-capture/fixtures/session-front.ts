/**
 * The session's front, as the captures run it: it prices a move and a swap through the savings
 * fixture, and the bell reads the backup fixture's saved attempt through the account's rotation
 * records. Both replace front-core imports of the same module, so one fixture carries the two.
 */
export * from "@obsidion/front-core/headless"
export { moveQuotes, recoverableRails, vaultSwapQuotes, vaultSwapTargets } from "./savings-quotes"
export { rotationView } from "./backup-rotations"
