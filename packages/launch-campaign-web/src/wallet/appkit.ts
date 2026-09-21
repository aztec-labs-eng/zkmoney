import { createAppKit, useAppKit as useReownAppKit } from "@reown/appkit/react"
import { mainnet } from "@reown/appkit/networks"
import { projectId, wagmiAdapter } from "./config"

let initialized = false

function ensureAppKitInitialized() {
  if (initialized) return
  initialized = true
  createAppKit({
    adapters: [wagmiAdapter],
    projectId,
    networks: [mainnet],
    metadata: {
      name: "zk.money",
      description: "zk.money launch campaign",
      url: window.location.origin,
      icons: [],
    },
    themeMode: "dark",
    // Privacy: don't fetch anything that ships the wallet address to WC servers. analytics:false
    // stops the CONNECT_SUCCESS event; history:false stops the transaction-history fetch.
    // Mandatory events, WC Core telemetry, and the identity/balance/RPC address-bearing calls are
    // additionally blocked at the network layer in ./block-wc-telemetry.
    // Wallets only: email and social logins are off, so the modal lists nothing but wallets.
    features: { analytics: false, history: false, email: false, socials: false },
  })
}

export function useAppKit() {
  ensureAppKitInitialized()
  return useReownAppKit()
}
