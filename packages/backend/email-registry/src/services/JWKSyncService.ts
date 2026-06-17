import { OidcKeyRegistryServer } from "./OidcKeyRegistryServer.js"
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
    // 1. Fetch the keys from the providers
    const providerJWKs = await this.fetchKeysFromProviders()
    console.log("providerJWKs", providerJWKs)

    // 2. Fetch the keys from the db
    const dbJWKs = await this.fetchKeysFromDb()
    console.log("dbJWKs", dbJWKs)

    // 3. Categorize the keys
    const flattenedProviderJwks = [...providerJWKs.google, ...providerJWKs.apple]
    const { newKeys, expiredKeys } = this.categorizeKeys(flattenedProviderJwks, dbJWKs)
    console.log("newKeys", newKeys)
    console.log("expiredKeys", expiredKeys)

    // 4. Atomically replace issuer-scoped key sets on-chain
    await this.writeProviderKeysToContract(providerJWKs, options)

    // 5. Mirror the flattened provider set in the DB cache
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
      publicKeyRegistry.getGooglePublicKeys(),
      publicKeyRegistry.getApplePublicKeys(),
    ])
    return {
      google: googleKeys.filter((key) => key.jwk_id != null).map((key) => BigInt(key.jwk_id!)),
      apple: appleKeys.filter((key) => key.jwk_id != null).map((key) => BigInt(key.jwk_id!)),
    }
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
