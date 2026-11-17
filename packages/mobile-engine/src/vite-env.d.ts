// Names the build's settings, so `import.meta.env` types them.
interface ImportMetaEnv {
  readonly VITE_NETWORK?: string
  readonly VITE_CONFIG_PROFILE_URL?: string
  readonly VITE_CONFIG_EXPECTED_PROFILE_ID?: string
  readonly VITE_L1_RPC_URL?: string
  readonly VITE_NODE_API_KEY?: string
  readonly VITE_LINK_ORIGIN?: string
}

declare module "virtual:baked-features" {
  /** The features document the build baked, or undefined when there was none to bake. */
  const bakedFeatures: unknown
  export default bakedFeatures
}
