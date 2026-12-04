/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The wallet's keyed L1 RPC (the WEB_WALLET_L1_RPC_URL secret), which serves logs back to the deployment. */
  readonly VITE_L1_RPC_URL?: string
}
