export const RELAYER_URL = import.meta.env.VITE_RELAYER_URL ?? "http://localhost:3457"
export const POLICY_ADDRESS = import.meta.env.VITE_POLICY_ADDRESS as `0x${string}`
export const PORTAL_ADDRESS = import.meta.env.VITE_PORTAL_ADDRESS as `0x${string}`
export const L1_TOKEN_ADDRESS = import.meta.env.VITE_L1_TOKEN_ADDRESS as `0x${string}`
export const L1_CHAIN_ID = BigInt(import.meta.env.VITE_L1_CHAIN_ID ?? "31337")
export const L2_BRIDGE_ADDRESS = import.meta.env.VITE_L2_BRIDGE_ADDRESS as string
export const L2_TOKEN_ADDRESS = import.meta.env.VITE_L2_TOKEN_ADDRESS as string
export const EMAIL_REGISTRY_ADDRESS = import.meta.env.VITE_EMAIL_REGISTRY_ADDRESS as string
export const FACTORY_ADDRESS = import.meta.env.VITE_FACTORY_ADDRESS as `0x${string}` | undefined
export const PAYLINK_STORAGE_URL =
  import.meta.env.VITE_PAYLINK_STORAGE_URL ?? "http://localhost:5020"
export const AZTEC_NODE_URL = import.meta.env.VITE_AZTEC_NODE_URL ?? "http://localhost:8080"
export const RELAYER_ACCOUNT_ADDRESS = import.meta.env.VITE_RELAYER_ACCOUNT_ADDRESS as string
export const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID ?? ""
export const TWITTER_CONSUMER_KEY = import.meta.env.VITE_TWITTER_CONSUMER_KEY ?? ""
export const TWITTER_CONSUMER_SECRET = import.meta.env.VITE_TWITTER_CONSUMER_SECRET ?? ""
export const PRIMUS_APP_ID = import.meta.env.VITE_PRIMUS_APP_ID ?? ""
export const PRIMUS_APP_SECRET = import.meta.env.VITE_PRIMUS_APP_SECRET ?? ""
