import { ContractName, IContractServiceStorage, NetworkType, Network } from "@obsidion/sdk"
import { ContractArtifact } from "@aztec/stdlib/abi"

/**
 * The mobile wallet's `IContractServiceStorage`: a per-process artifact memo, network-scoped.
 *
 * Nothing is persisted. Addresses come from the config profile, refetched at every boot, so there
 * is no contract state worth keeping across sessions — and none that could go stale. Keys under
 * the wallet's old `obsidion_contracts_*` AsyncStorage namespaces are inert on existing installs.
 */
export class MobileContractServiceStorage implements IContractServiceStorage {
  private artifactCache = new Map<NetworkType, Map<ContractName, Promise<ContractArtifact>>>()

  constructor(private network: NetworkType = Network.TESTNET) {}

  private ensureArtifactCache(): Map<ContractName, Promise<ContractArtifact>> {
    if (!this.artifactCache.has(this.network)) {
      this.artifactCache.set(this.network, new Map())
    }
    return this.artifactCache.get(this.network)!
  }

  getArtifactCache(): Map<ContractName, Promise<ContractArtifact>> {
    return this.ensureArtifactCache()
  }

  setArtifactCache(name: ContractName, artifactPromise: Promise<ContractArtifact>): void {
    this.ensureArtifactCache().set(name, artifactPromise)
  }
}
