import { OidcKeyRegistryServer } from "./OidcKeyRegistryServer.js"
import { PublicKeyRegistry, SUPPORTED_OIDC_ISSUERS } from "@obsidion/sdk"
import type { SendInteractionOptions } from "@aztec/aztec.js/contracts"

/** Per-issuer JWK id sets, keyed by OIDC issuer URL. */
export type ProviderJwkSets = Record<string, bigint[]>

export class JWKSyncService {
  private registryServer: OidcKeyRegistryServer

  constructor(registryServer: OidcKeyRegistryServer) {
    this.registryServer = registryServer
  }

  // Atomically replaces each issuer's on-chain key set with the provider's current JWKS.
  public async syncJwkKeys(options?: SendInteractionOptions): Promise<Record<string, number>> {
    const providerJWKs = await this.fetchKeysFromProviders()
    await this.writeProviderKeysToContract(providerJWKs, options)
    return Object.fromEntries(
      Object.entries(providerJWKs).map(([issuer, ids]) => [issuer, ids.length]),
    )
  }

  public async fetchKeysFromProviders(): Promise<ProviderJwkSets> {
    const publicKeyRegistry = new PublicKeyRegistry()
    const entries = await Promise.all(
      SUPPORTED_OIDC_ISSUERS.map(async (issuer) => {
        const keys = await publicKeyRegistry.getPublicKeysByIssuer(issuer)
        const ids = keys.filter((key) => key.jwk_id != null).map((key) => BigInt(key.jwk_id!))
        // An empty set would zero out that issuer's on-chain allowlist and brick its claims —
        // treat it as a bad fetch, never a rotation.
        if (ids.length === 0) {
          throw new Error(`Provider returned an empty JWKS for ${issuer} — refusing to sync`)
        }
        return [issuer, ids] as const
      }),
    )
    return Object.fromEntries(entries)
  }

  private async writeProviderKeysToContract(
    jwks: ProviderJwkSets,
    options?: SendInteractionOptions,
  ): Promise<void> {
    for (const [issuer, jwkIds] of Object.entries(jwks)) {
      await this.registryServer.setIssuerJwks(issuer, jwkIds, options)
    }
  }
}
