import type { CardEnv } from "@obsidion/wallet-features/flows/card/cardController"

/** Shows the Card tab (`VITE_CARD=true`). Off by default: the tab and its chunk stay out of the build. */
export const cardEnabled = import.meta.env.VITE_CARD === "true"

const url = (value: string | undefined, fallback: string) => value || fallback

/**
 * The card environment of this build. `VITE_CARD_ENV=test` allows the test KYC proof and the provider simulator
 * panel. The service URLs default to the local Card System ports (port base 23000).
 */
export function cardEnv(): CardEnv {
  const env = import.meta.env
  return {
    env: env.VITE_CARD_ENV === "test" ? "test" : "prod",
    urls: {
      card: url(env.VITE_CARD_API_URL, "http://127.0.0.1:23101"),
      ledger: url(env.VITE_CARD_LEDGER_URL, "http://127.0.0.1:23102"),
      settler: url(env.VITE_CARD_SETTLER_URL, "http://127.0.0.1:23103"),
      ...(env.VITE_CARD_ENV === "test"
        ? { sim: url(env.VITE_CARD_SIM_URL, "http://127.0.0.1:23110") }
        : {}),
    },
    ...(env.VITE_CARD_PROVIDER_KEY ? { providerPublicKey: env.VITE_CARD_PROVIDER_KEY } : {}),
  }
}
