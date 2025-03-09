/// <reference types="vite/client" />
/// <reference types="vite-plugin-svgr/client" />

interface ImportMetaEnv {
  readonly VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE: string
  readonly VITE_ENV: string
  readonly VITE_WALLET_URL: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
