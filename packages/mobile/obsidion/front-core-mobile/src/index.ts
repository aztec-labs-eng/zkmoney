/**
 * Mobile wrapper for @obsidion/front-core
 *
 * This package re-exports everything from @obsidion/front-core but ensures
 * that all Aztec dependencies (@aztec/foundation, @aztec/bb.js, etc.) resolve
 * to the mobile-specific forks in the mobile workspace.
 *
 * This is necessary because:
 * 1. front-core must remain environment-agnostic (usable by l1-bridge)
 * 2. wallet-mobile needs to use mobile-specific Aztec forks
 * 3. pnpm.overrides only work within a workspace, not across link: dependencies
 *
 * By creating this wrapper in the mobile workspace, we ensure that when
 * wallet-mobile imports @obsidion/front-core, it gets the mobile forks.
 */

// Re-export everything from the original front-core (via link: as front-core-impl)
export * from "@obsidion/front-core-impl"
