import { OidcKeyRegistryServer } from "./OidcKeyRegistryServer.js"
import { PublicKeyRegistry } from "@obsidion/sdk"
import type { SendInteractionOptions } from "@aztec/aztec.js/contracts"

type ProviderJwkSets = {
  google: bigint[]
  apple: bigint[]
}

export class JWKSyncService {
  private registryServer: OidcKeyRegistryServer

  constructor(registryServer: OidcKeyRegistryServer) {
    this.registryServer = registryServer
  }

  // Atomically replaces each issuer's on-chain key set with the provider's current JWKS.
  public async syncJwkKeys(options?: SendInteractionOptions): Promise<{
    google: number
    apple: number
  }> {
    const providerJWKs = await this.fetchKeysFromProviders()
    await this.writeProviderKeysToContract(providerJWKs, options)
    return {
      google: providerJWKs.google.length,
      apple: providerJWKs.apple.length,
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

  private async writeProviderKeysToContract(
    jwks: ProviderJwkSets,
    options?: SendInteractionOptions,
  ): Promise<void> {
    await this.registryServer.setGoogleJwks(jwks.google, options)
    await this.registryServer.setAppleJwks(jwks.apple, options)
  }
}
