/**
 * Mobile wrapper for @oxide/l1-contracts
 *
 * Re-exports everything from @oxide/l1-contracts so the account-service userSignup
 * encoders + OxideAccount reads are importable by name in the mobile workspace,
 * with oxide's transitive Aztec deps resolving to the mobile forks.
 */
export * from "@oxide/l1-contracts-impl"
