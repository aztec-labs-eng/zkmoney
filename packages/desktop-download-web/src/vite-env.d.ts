/// <reference types="vite/client" />

/** Set by vite.config.ts: "mainnet" for the production slot's build, "testnet" for every other build. */
declare const __ENCLAVE_NETWORK__: "mainnet" | "testnet"

interface ImportMetaEnv {
  /** "true" to render draft FAQ entries with a label. Set by the PR-preview build only. */
  readonly VITE_DOCS_SHOW_DRAFTS?: string
}
