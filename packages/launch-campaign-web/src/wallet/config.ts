import { createStorage, noopStorage } from "wagmi"
import { mainnet } from "@reown/appkit/networks"
import { WagmiAdapter } from "@reown/appkit-adapter-wagmi"
import "./block-wc-telemetry"

export const projectId =
  (import.meta.env.VITE_WALLETCONNECT_PROJECT_ID as string | undefined) ||
  "119816ec622bbdb56824439b1e72e824"

export const networks = [mainnet]

export const wagmiAdapter = new WagmiAdapter({
  // Persist wagmi state (which includes the connected address) in localStorage, NOT a cookie.
  // cookieStorage would attach the address to every same-origin request, including the API calls
  // that also carry the auth session cookie, letting the server link the address to the X handle.
  // That breaks the whole point of client-side proving. localStorage never leaves the browser.
  storage: createStorage({
    storage: typeof window !== "undefined" ? window.localStorage : noopStorage,
  }),
  projectId,
  networks,
})
