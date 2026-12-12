/**
 * The card tab's build settings. The tab shows only when `VITE_CARD_API_URL` is set. The program's contract addresses
 * are the same for every Vault of a network, and the Vault's address depends on them.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { WalletError } from "@obsidion/front-core"
import type { CardEnv } from "@obsidion/wallet-features/flows/card/cardKit"

const env = import.meta.env as Record<string, string | undefined>

/** The Card API, the Co-signer and the Vault Manager (`VITE_CARD_API_URL`, `VITE_CARD_COSIGNER_URL`, `VITE_CARD_VAULT_MANAGER_URL`). */
const urls = {
  cardApi: env.VITE_CARD_API_URL ?? "",
  cosigner: env.VITE_CARD_COSIGNER_URL ?? "",
  vaultManager: env.VITE_CARD_VAULT_MANAGER_URL ?? "",
}

/** The Card tab and its nav entry show only where a Card API is set. */
export const cardEnabled = urls.cardApi !== ""

/** One cent is 10^16 token base units. The limit is a number of cents per UTC day. */
const DEFAULT_DEBIT_LIMIT_CENTS = 1_000_000n

/**
 * The values the card flows take from the build: the three services, and the contract addresses
 * (`VITE_CARD_SETTLEMENT`, `VITE_CARD_OPERATOR`, `VITE_CARD_COSIGNER_REGISTRY`). A missing address stops the flows with
 * a clear error instead of deploying a Vault with a wrong program.
 */
export function cardBuildEnv(verifier: CardEnv["verifier"]): CardEnv {
  const address = (name: string) => {
    const value = env[name]
    if (!value)
      throw new WalletError(
        "config.invalid",
        `${name} is not set. The card tab needs it to find the user's Vault.`,
      )
    return AztecAddress.fromStringUnsafe(value)
  }
  return {
    endpoints: urls,
    network: {
      settlement: address("VITE_CARD_SETTLEMENT"),
      operator: address("VITE_CARD_OPERATOR"),
      cosignerRegistry: address("VITE_CARD_COSIGNER_REGISTRY"),
      debitLimit: BigInt(env.VITE_CARD_DEBIT_LIMIT_CENTS ?? DEFAULT_DEBIT_LIMIT_CENTS) * 10n ** 16n,
    },
    fetch: (url, init) => fetch(url, init),
    verifier,
    // The provider's public key (PEM). The Card API has no route for it, so the build gives it.
    providerPublicKey: env.VITE_CARD_PROVIDER_PUBLIC_KEY ?? "",
  }
}
