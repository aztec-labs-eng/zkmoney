/**
 * Shared validation patterns for Zod schemas across all ENS gateway routes.
 */

/** Tag name: lowercase alphanumeric with hyphens, no leading/trailing hyphens */
export const TAG_REGEX = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/

/**
 * Tags that collide with infrastructure hostnames or the ENS anchor
 * hierarchy. The wildcard CCIP resolver sits directly on the tier anchor
 * (e.g. staging.zk.money), and resolution extracts the FIRST label as the
 * username — so a user registering "staging" would capture ENS lookups of
 * staging.zk.money itself, and "www"/"app"/... would shadow plausible
 * future service names. Rejected at registration and rename.
 */
export const RESERVED_TAGS = new Set([
  // tier anchors + tier names
  "staging",
  "dev",
  "prod",
  "production",
  "test",
  "testnet",
  "mainnet",
  // brand / zone labels
  "zk",
  "money",
  "obsidion",
  "zkmon",
  // legacy anchor level
  "kz",
  // service hostnames + plausible future ones
  "www",
  "app",
  "api",
  "ens",
  "ens-gateway",
  "gateway",
  "fees",
  "email",
  "email-registry",
  "mail",
  "addresses",
  "registry",
  "paylink",
  "bridge",
  "relayer",
  // generic squat-bait
  "admin",
  "root",
  "owner",
  "support",
  "help",
  "info",
])

/** Aztec L2 address: 0x-prefixed, 64 hex chars (32 bytes) */
export const L2_ADDRESS_REGEX = /^0x[0-9a-fA-F]{64}$/

/** Ethereum L1 address: 0x-prefixed, 40 hex chars (20 bytes) */
export const ETH_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/

/** Generic 0x-prefixed hex string (variable length) */
export const HEX_PREFIX_REGEX = /^0x[0-9a-fA-F]+$/

/** Hex data with optional 0x prefix (used for CCIP-Read calldata) */
export const HEX_REGEX = /^(0x)?[a-fA-F0-9]+$/

/** Standard base64 encoding */
export const BASE64_REGEX = /^[A-Za-z0-9+/]+=*$/
