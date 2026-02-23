/**
 * Backend-specific constants for fee services
 * These are NOT intended for client-side use
 */

// Mnemonic for the service's L1 wallet (for bridging fee juice)
export const SERVICE_MNEMONIC =
  process.env.SERVICE_MNEMONIC || "test test test test test test test test test test test junk"
export const SERVICE_HD_INDEX = parseInt(process.env.SERVICE_HD_INDEX || "0")

// Service's Aztec private key (for deploying FPCs and claiming)
export const SERVICE_AZTEC_PRIVATE_KEY = process.env.SERVICE_AZTEC_PRIVATE_KEY

// Network name (testnet, mainnet, local)
export const NETWORK = process.env.NETWORK || "local"
