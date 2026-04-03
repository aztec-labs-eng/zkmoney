import { EmailRegistryServer } from "./EmailRegistryServer"
import { PublicKeyRegistry } from "@obsidion/sdk"
import RegistryStore from "../registryStore.js"
import type { SendInteractionOptions } from "@aztec/aztec.js/contracts"

type SortedKeys = {
  newKeys: bigint[]
  expiredKeys: bigint[]
}

export class JWKSyncService {
  private emailRegistryServer: EmailRegistryServer

  constructor(emailRegistryServer: EmailRegistryServer) {
    this.emailRegistryServer = emailRegistryServer
  }

  public async syncJwkKeys(options?: SendInteractionOptions): Promise<{
    added: bigint[]
    removed: bigint[]
    time: string | undefined
  }> {
    // 1. Fetch the keys from the providers
    const providerJWKs = await this.fetchKeysFromProviders(false)
    console.log("providerJWKs", providerJWKs)

    // 2. Fetch the keys from the db
    const dbJWKs = await this.fetchKeysFromDb()
    console.log("dbJWKs", dbJWKs)

    // 3. Categorize the keys
    const { newKeys, expiredKeys } = this.categorizeKeys(providerJWKs, dbJWKs)
    console.log("newKeys", newKeys)
    console.log("expiredKeys", expiredKeys)

    // 4. Add the new keys to the contract
    await this.addKeysToContract(newKeys, options)

    // 5. Remove the expired keys from the contract
    await this.removeKeysFromContract(expiredKeys, options)

    // 6. Check the cache control to see when we need to fetch again
    const time = await this.getGoogleCacheControl()

    return {
      added: newKeys,
      removed: expiredKeys,
      time: time,
    }
  }

  public async fetchKeysFromProviders(cacheControl: boolean): Promise<bigint[]> {
    const allKeys = await Promise.all([
      this.fetchGooglePublicKeys(cacheControl),
      // add more providers as needed
    ])

    return allKeys.flat()
  }

  public async getGoogleCacheControl(): Promise<string | undefined> {
    const publicKeyRegistry = new PublicKeyRegistry()
    const result = await publicKeyRegistry.getPublicKeys(true)

    if (!Array.isArray(result)) {
      return result.cacheControl
    }

    return undefined
  }

  public async fetchGooglePublicKeys(cacheControl: boolean): Promise<bigint[]> {
    const publicKeyRegistry = new PublicKeyRegistry()
    const publicKeys = await publicKeyRegistry.getPublicKeys(cacheControl)
    if (Array.isArray(publicKeys)) {
      return publicKeys.map((key) => key.jwk_id)
    } else {
      return publicKeys.publicKeys.map((key) => key.jwk_id)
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

    // new keys that are not in the db, but are in the new providers set
    const newKeys = providerKeys.filter((k) => !dbSet.has(k.toString()))

    // expired keys, are in the db, but not in the new providers set
    const expiredKeys = dbKeys.filter((k) => !providerSet.has(k.toString()))

    return { newKeys, expiredKeys }
  }

  private async addKeysToContract(keys: bigint[], options?: SendInteractionOptions): Promise<void> {
    if (keys.length === 0) {
      console.log("No keys to add to contract")
      return
    }

    for (const key of keys) {
      const isValid = await this.emailRegistryServer.simulatePublicIsValidJwk(key)

      if (!isValid) {
        await this.emailRegistryServer.addJWK(key, options)

        // Add the key to the db once added to the contract
        const addResult = await RegistryStore.addJwkId(key, this.emailRegistryServer.networkId)
        if (addResult.isErr()) {
          console.log("Error adding JWK ID to db:", addResult.error)
        }
      } else {
        console.log(`JWK ID is valid: ${key}`)
      }
    }
  }

  private async removeKeysFromContract(
    keys: bigint[],
    options?: SendInteractionOptions,
  ): Promise<void> {
    if (keys.length === 0) {
      console.log("No keys to remove from contract")
      return
    }
    for (const key of keys) {
      const isValid = await this.emailRegistryServer.simulatePublicIsValidJwk(key)

      if (isValid) {
        await this.emailRegistryServer.removeJWK(key, options)

        const removeResult = await RegistryStore.removeJwkId(
          key,
          this.emailRegistryServer.networkId,
        )

        if (removeResult.isErr()) {
          console.error("Error removing JWK ID from db:", removeResult.error)
        }
      } else {
        console.log(`JWK ID is not valid: ${key}`)
      }
    }
  }
}
