import {
  APPLE_OIDC_ISSUER,
  GOOGLE_OIDC_ISSUER,
  OidcKeyRegistryServer,
} from "./OidcKeyRegistryServer.js"
import { PublicKeyRegistry } from "@obsidion/sdk"
import RegistryStore from "../registryStore.js"
import type { SendInteractionOptions } from "@aztec/aztec.js/contracts"

type SortedKeys = {
  newKeys: bigint[]
  expiredKeys: bigint[]
}

type ProviderJwkSets = {
  google: bigint[]
  apple: bigint[]
}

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

    const flattenedProviderJwks = [...providerJWKs.google, ...providerJWKs.apple]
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
    const [googleKeys, appleKeys] = await Promise.all([
      publicKeyRegistry.getPublicKeysByIssuer(GOOGLE_OIDC_ISSUER),
      publicKeyRegistry.getPublicKeysByIssuer(APPLE_OIDC_ISSUER),
    ])
    const sets = {
      google: googleKeys.filter((key) => key.jwk_id != null).map((key) => BigInt(key.jwk_id!)),
      apple: appleKeys.filter((key) => key.jwk_id != null).map((key) => BigInt(key.jwk_id!)),
    }
    // An empty set would zero out that issuer's on-chain allowlist and brick its claims —
    // treat it as a bad fetch, never a rotation.
    if (sets.google.length === 0 || sets.apple.length === 0) {
      throw new Error("Provider returned an empty JWKS — refusing to sync")
    }
    return sets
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
    await this.emailRegistryServer.setGoogleJwks(jwks.google, options)
    await this.emailRegistryServer.setAppleJwks(jwks.apple, options)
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
