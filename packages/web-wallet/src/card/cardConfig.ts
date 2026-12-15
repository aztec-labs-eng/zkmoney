/**
 * Card build settings, read from the Vite env. The card tab exists only when `VITE_CARD_API_URL` is
 * set: it is the feature flag. A build without it carries no card route and no nav entry.
 */
export interface CardConfig {
  apiUrl: string
  /** The fake provider's control routes. A panel for them shows only when this is set. */
  simUrl?: string
  /** URL of the compiled Vault contract artifact (JSON). */
  vaultArtifactUrl: string
  /** The provider's public key (PEM) for the encrypted card-details session. */
  providerPublicKey: string
  /** Sends a development stand-in for the identity proof, which is not built yet. */
  devIdentity: boolean
}

export function readCardConfig(env: Record<string, unknown> = import.meta.env): CardConfig | null {
  const apiUrl = env.VITE_CARD_API_URL
  if (typeof apiUrl !== "string" || apiUrl === "") return null
  const text = (name: string) => (typeof env[name] === "string" ? (env[name] as string) : "")
  const simUrl = text("VITE_CARD_SIM_URL")
  return {
    apiUrl: apiUrl.replace(/\/$/, ""),
    ...(simUrl ? { simUrl: simUrl.replace(/\/$/, "") } : {}),
    vaultArtifactUrl: text("VITE_CARD_VAULT_ARTIFACT_URL"),
    providerPublicKey: text("VITE_CARD_PROVIDER_PUBLIC_KEY"),
    devIdentity: text("VITE_CARD_DEV_IDENTITY") === "true",
  }
}

/** Whether this build has the card tab. A literal read, so a build without the flag folds it away. */
export const CARD_ENABLED = Boolean(import.meta.env.VITE_CARD_API_URL)
