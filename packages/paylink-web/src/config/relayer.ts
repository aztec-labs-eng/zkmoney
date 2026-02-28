export const RELAYER_URL = import.meta.env.VITE_RELAYER_URL ?? "http://localhost:3457"
export const POLICY_ADDRESS = import.meta.env.VITE_POLICY_ADDRESS as `0x${string}`
export const PORTAL_ADDRESS = import.meta.env.VITE_PORTAL_ADDRESS as `0x${string}`
export const L1_TOKEN_ADDRESS = import.meta.env.VITE_L1_TOKEN_ADDRESS as `0x${string}`
export const L1_CHAIN_ID = BigInt(import.meta.env.VITE_L1_CHAIN_ID ?? "31337")
export const L2_BRIDGE_ADDRESS = import.meta.env.VITE_L2_BRIDGE_ADDRESS as string
export const L2_TOKEN_ADDRESS = import.meta.env.VITE_L2_TOKEN_ADDRESS as string
