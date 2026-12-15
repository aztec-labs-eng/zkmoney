import type { CardEnv } from "@obsidion/wallet-features/flows/card/cardController"

/** Shows the Card tab (`VITE_CARD=true`). Off by default: the tab and its chunk stay out of the build. */
export const cardEnabled = import.meta.env.VITE_CARD === "true"

const url = (value: string | undefined, fallback: string) => value || fallback

/**
 * The card environment of this build. `VITE_CARD_ENV=test` allows the test KYC proof and the provider simulator
 * panel. The user API and the provider simulator default to the local Card System ports (port base 25000, as the e2e run sets them). The co-signer URL comes from the user API's `/v1/config`.
 */
export function cardEnv(): CardEnv {
  const env = import.meta.env
  return {
    env: env.VITE_CARD_ENV === "test" ? "test" : "prod",
    urls: {
      card: url(env.VITE_CARD_API_URL, "http://127.0.0.1:25102"),
      ...(env.VITE_CARD_ENV === "test"
        ? { sim: url(env.VITE_CARD_SIM_URL, "http://127.0.0.1:25110") }
        : {}),
    },
    ...(env.VITE_CARD_PROVIDER_KEY ? { providerPublicKey: env.VITE_CARD_PROVIDER_KEY } : {}),
  }
}
