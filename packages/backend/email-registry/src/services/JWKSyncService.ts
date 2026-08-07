import { OidcKeyRegistryServer } from "./OidcKeyRegistryServer.js"
import { PublicKeyRegistry, SUPPORTED_OIDC_ISSUERS } from "@obsidion/sdk"
import RegistryStore from "../registryStore.js"
import type { SendInteractionOptions } from "@aztec/aztec.js/contracts"

type SortedKeys = {
  newKeys: bigint[]
  expiredKeys: bigint[]
}

/** Per-issuer JWK id sets, keyed by OIDC issuer URL. */
type ProviderJwkSets = Record<string, bigint[]>

export class JWKSyncService {
  private emailRegistryServer: OidcKeyRegistryServer

  constructor(emailRegistryServer: OidcKeyRegistryServer) {
    this.emailRegistryServer = emailRegistryServer
  }

  public async syncJwkKeys(options?: SendInteractionOptions): Promise<{
    added: bigint[]
    removed: bigint[]
  }> {
    const providerJWKs = await this.fetchKeysFromProviders()
    const dbJWKs = await this.fetchKeysFromDb()

    const flattenedProviderJwks = Object.values(providerJWKs).flat()
    const { newKeys, expiredKeys } = this.categorizeKeys(flattenedProviderJwks, dbJWKs)

    if (newKeys.length === 0 && expiredKeys.length === 0) {
      console.log("JWK sets unchanged — skipping on-chain write")
      return { added: [], removed: [] }
    }
    console.log("JWK change detected:", { newKeys, expiredKeys })

    // Contract before DB: a failed write leaves the diff in place, so the next run retries.
    await this.writeProviderKeysToContract(providerJWKs, options)
    await this.addKeysToDb(newKeys)
    await this.removeKeysFromDb(expiredKeys)

    return {
      added: newKeys,
      removed: expiredKeys,
    }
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

  public async fetchKeysFromDb(): Promise<bigint[]> {
    const keysResult = await RegistryStore.getJwkIds(this.emailRegistryServer.networkId)
    if (keysResult.isErr()) {
      throw new Error(keysResult.error.message)
    }
    return keysResult.value.map((key: { id: bigint; lastUpdated: number }) => key.id)
  }

  public categorizeKeys(providerKeys: bigint[], dbKeys: bigint[]): SortedKeys {
    const providerSet = new Set(providerKeys.map((k) => k.toString()))
    const dbSet = new Set(dbKeys.map((k) => k.toString()))

    const newKeys = providerKeys.filter((k) => !dbSet.has(k.toString()))
    const expiredKeys = dbKeys.filter((k) => !providerSet.has(k.toString()))

    return { newKeys, expiredKeys }
  }

  private async writeProviderKeysToContract(
    jwks: ProviderJwkSets,
    options?: SendInteractionOptions,
  ): Promise<void> {
    for (const [issuer, jwkIds] of Object.entries(jwks)) {
      await this.emailRegistryServer.setIssuerJwks(issuer, jwkIds, options)
    }
  }

  private async addKeysToDb(keys: bigint[]): Promise<void> {
    if (keys.length === 0) {
      console.log("No keys to add to db")
      return
    }

    for (const key of keys) {
      const addResult = await RegistryStore.addJwkId(key, this.emailRegistryServer.networkId)
      if (addResult.isErr()) {
        console.log("Error adding JWK ID to db:", addResult.error)
      }
    }
  }

  private async removeKeysFromDb(keys: bigint[]): Promise<void> {
    if (keys.length === 0) {
      console.log("No keys to remove from db")
      return
    }
    for (const key of keys) {
      const removeResult = await RegistryStore.removeJwkId(key, this.emailRegistryServer.networkId)
      if (removeResult.isErr()) {
        console.error("Error removing JWK ID from db:", removeResult.error)
      }
    }
  }
}
