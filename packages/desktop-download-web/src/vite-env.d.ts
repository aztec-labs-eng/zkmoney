/// <reference types="vite/client" />

/** Set by vite.config.ts: "mainnet" for the production slot's build, "testnet" for every other build. */
declare const __ENCLAVE_NETWORK__: "mainnet" | "testnet"

/** Set by vite.config.ts: the wallet the donation card's Donate opens (api/donation-card.ts). */
declare const __XCARD_WALLET_ORIGIN__: string

interface ImportMetaEnv {
  /** "true" to render draft FAQ entries with a label. Set by the PR-preview build only. */
  readonly VITE_DOCS_SHOW_DRAFTS?: string
  /** The donation card's overrides (src/xcard/cardConfig.ts) and node key (src/xcard/cardSource.ts). */
  readonly VITE_XCARD_PROFILE_URL?: string
  readonly VITE_XCARD_L1_RPC_URL?: string
  readonly VITE_XCARD_NODE_API_KEY?: string
  /** "true" to serve the card's ?demo=1 and ?fixture= states. Set by the PR-preview build only. */
  readonly VITE_XCARD_FIXTURES?: string
}
