/// <reference types="vite/client" />
/// <reference types="vite-plugin-svgr/client" />

interface ImportMetaEnv {
  readonly VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE: string
  readonly VITE_ENV: string
  readonly VITE_WALLET_URL: string
  readonly VITE_BACKEND_URL: string
  readonly VITE_GOOGLE_CLIENT_ID: string
  readonly VITE_USE_HARDCODED_ARTIFACTS: string
  readonly VITE_USE_LOCAL_ARTIFACT_FOR_TOKEN: string
  readonly VITE_UNDER_MAINTENANCE: string
  readonly VITE_ADDRESS_REGISTRY_URL: string
  readonly VITE_EMAIL_REGISTRY_URL: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
