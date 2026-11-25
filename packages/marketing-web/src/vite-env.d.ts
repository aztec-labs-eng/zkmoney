/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The donation card's overrides (src/xcard/cardConfig.ts). */
  readonly VITE_XCARD_PROFILE_URL?: string
  readonly VITE_XCARD_L1_RPC_URL?: string
}
