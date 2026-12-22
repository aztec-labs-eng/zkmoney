import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { ContractName, IContractServiceStorage, NetworkType } from "@obsidion/sdk"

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
