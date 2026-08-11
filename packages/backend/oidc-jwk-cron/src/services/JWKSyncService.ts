import { OidcKeyRegistryServer } from "./OidcKeyRegistryServer.js"
import { PublicKeyRegistry, SUPPORTED_OIDC_ISSUERS } from "@obsidion/sdk"
import {
  SyncStateStore,
  fingerprintJwkIds,
  type IssuerFingerprints,
} from "./SyncStateStore.js"
import type { SendInteractionOptions } from "@aztec/aztec.js/contracts"

/** Per-issuer JWK id sets, keyed by OIDC issuer URL. */
export type ProviderJwkSets = Record<string, bigint[]>

export class JWKSyncService {
  private registryServer: OidcKeyRegistryServer
  private stateStore?: SyncStateStore

  constructor(registryServer: OidcKeyRegistryServer, stateStore?: SyncStateStore) {
    this.registryServer = registryServer
    this.stateStore = stateStore
  }

  // Atomically replaces each issuer's on-chain key set with the provider's current JWKS.
  // With a state store, issuers whose fingerprint is unchanged are skipped. Contract writes
  // happen before the state save, so a failed write leaves the stale fingerprint in place and
  // the next run retries.
  public async syncJwkKeys(options?: SendInteractionOptions): Promise<{
    synced: Record<string, number>
    skipped: string[]
  }> {
    const providerJWKs = await this.fetchKeysFromProviders()
    const state = this.stateStore ? await this.stateStore.load() : {}

    const fingerprints: IssuerFingerprints = {}
    const synced: Record<string, number> = {}
    const skipped: string[] = []

    for (const [issuer, jwkIds] of Object.entries(providerJWKs)) {
      const fingerprint = fingerprintJwkIds(jwkIds)
      fingerprints[issuer] = fingerprint
      if (this.stateStore && state[issuer] === fingerprint) {
        skipped.push(issuer)
        continue
      }
      await this.registryServer.setIssuerJwks(issuer, jwkIds, options)
      synced[issuer] = jwkIds.length
    }

    if (this.stateStore && Object.keys(synced).length > 0) {
      await this.stateStore.save(fingerprints)
    }
    return { synced, skipped }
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
}
