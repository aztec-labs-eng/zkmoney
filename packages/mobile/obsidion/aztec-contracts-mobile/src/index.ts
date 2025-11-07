/**
 * Mobile wrapper for @obsidion/sdk (aztec-contracts)
 *
 * This package re-exports everything from @obsidion/sdk but ensures
 * that all Aztec dependencies (@aztec/pxe, @aztec/foundation, etc.) resolve
 * to the mobile-specific forks in the mobile workspace.
 *
 * This is necessary because:
 * 1. aztec-contracts must remain environment-agnostic (usable by wallet-web, backend)
 * 2. wallet-mobile needs to use mobile-specific Aztec forks
 * 3. pnpm.overrides only work within a workspace, not across link: dependencies
 *
 * By creating this wrapper in the mobile workspace, we ensure that when
 * wallet-mobile imports @obsidion/sdk, it gets the mobile forks.
 */

// Re-export everything from the original aztec-contracts
export * from "@obsidion/sdk-impl"
