import dotenv from "dotenv"

dotenv.config()

export const AZTEC_NODE_URL = process.env.AZTEC_NODE_URL || "http://localhost:8080"
export const PXE_URL = process.env.PXE_URL || "http://localhost:8081"
export const L1_RPC_URL = process.env.L1_RPC_URL || "http://localhost:8545"
export const L1_CHAIN_ID = parseInt(process.env.L1_CHAIN_ID || "31337")

// Mnemonic for the service's L1 wallet (for bridging fee juice)
export const SERVICE_MNEMONIC =
  process.env.SERVICE_MNEMONIC || "test test test test test test test test test test test junk"
export const SERVICE_HD_INDEX = parseInt(process.env.SERVICE_HD_INDEX || "0")

// Service's Aztec private key (for deploying FPCs and claiming)
export const SERVICE_AZTEC_PRIVATE_KEY = process.env.SERVICE_AZTEC_PRIVATE_KEY

// Network name (testnet, mainnet, local)
export const NETWORK = process.env.NETWORK || "local"
