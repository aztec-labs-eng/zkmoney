// Names the build's settings, so `import.meta.env` types them.
interface ImportMetaEnv {
  readonly VITE_NETWORK?: string
  readonly VITE_CONFIG_PROFILE_URL?: string
  readonly VITE_CONFIG_EXPECTED_PROFILE_ID?: string
  readonly VITE_L1_RPC_URL?: string
  readonly VITE_NODE_API_KEY?: string
  readonly VITE_LINK_ORIGIN?: string
  readonly VITE_PREDICATE_VERIFICATION_HASH?: string
  readonly VITE_PREDICATE_CHAIN?: string
  readonly VITE_PREDICATE_BASE_URL?: string
  readonly VITE_PREDICATE_DISABLED?: string
}
