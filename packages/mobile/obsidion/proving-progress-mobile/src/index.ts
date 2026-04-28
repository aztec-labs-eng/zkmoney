/**
 * Mobile wrapper for @obsidion/proving-progress
 *
 * Re-exports everything from the root-workspace package so wallet-mobile
 * can depend on it via `workspace:*` (mirroring sdk-mobile / front-core-mobile).
 *
 * pnpm.overrides in packages/mobile/package.json remaps @obsidion/proving-progress
 * to this wrapper for every package inside the mobile workspace.
 */
export * from "@obsidion/proving-progress-impl"
