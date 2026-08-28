import type { ContractArtifact } from "@aztec/stdlib/abi"
import { ContractName, IContractServiceStorage, NetworkType } from "@obsidion/sdk"

/**
 * The web wallet's `IContractServiceStorage`: a per-process artifact memo, network-scoped so one
 * origin can hold sandbox/testnet/mainnet caches side by side.
 *
 * Nothing is persisted. Every address the wallet resolves comes from the config profile, which is
 * refetched at each boot and cached nowhere, so there is no contract state worth keeping across
 * sessions — and none that could go stale.
 */
export class BrowserContractServiceStorage implements IContractServiceStorage {
  private artifactCache = new Map<NetworkType, Map<ContractName, Promise<ContractArtifact>>>()

  constructor(private network: NetworkType) {}

  switchNetwork(network: NetworkType) {
    this.network = network
  }

  private ensureArtifactCache(): Map<ContractName, Promise<ContractArtifact>> {
    let cache = this.artifactCache.get(this.network)
    if (!cache) {
      cache = new Map()
      this.artifactCache.set(this.network, cache)
    }
    return cache
  }

  getArtifactCache(): Map<ContractName, Promise<ContractArtifact>> {
    return this.ensureArtifactCache()
  }

  setArtifactCache(name: ContractName, artifactPromise: Promise<ContractArtifact>): void {
    this.ensureArtifactCache().set(name, artifactPromise)
  }
}
