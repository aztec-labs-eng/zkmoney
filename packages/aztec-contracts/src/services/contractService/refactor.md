You're absolutely right - artifactOptions is misleading if it's going to control more than just
artifacts. Here's how I'd refactor it:

1. Rename the type in types.ts

```ts
// Replace ArtifactOptions with:
export interface ContractServiceOptions {
  useHardcodedArtifact: boolean
  useLocalArtifactForToken: boolean
  useHardcodedAddresses: boolean
  dirPath?: string
}

// Optional: Keep the old name as an alias for backward compatibility
/** @deprecated Use ContractServiceOptions instead */
export type ArtifactOptions = ContractServiceOptions
```

2. Update ContractService.ts

```ts
// ... existing code ...
import {
  ContractServiceOptions, // Changed from ArtifactOptions
  ContractName,
  IContractServiceStorage,
  NetworkType,
  FetchFunction,
} from "./types.js"

// ... existing code ...

export class ContractService {
  // ... other properties ...
  private options: ContractServiceOptions // Renamed from artifactOptions

  public static getInstance(
    storage?: IContractServiceStorage,
    node?: AztecNode,
    pxe?: PXE,
    network?: NetworkType,
    options?: ContractServiceOptions, // Renamed parameter
    addressRegistryURL: string = ADDRESS_REGISTRY_URL,
    artifactRegistryURL: string = ARTIFACT_REGISTRY_URL,
    contracts: ContractName[] = [...DEFAULT_CONTRACTS_NAME],
    fetchFunction?: FetchFunction,
  ): ContractService {
    // ... existing code, pass `options` instead of `artifactOptions`
  }

  private constructor(
    storage: IContractServiceStorage,
    node: AztecNode,
    pxe: PXE,
    network: NetworkType = "testnet",
    addressRegistryURL: string,
    artifactRegistryURL: string,
    contracts: ContractName[] = [...DEFAULT_CONTRACTS_NAME],
    options?: ContractServiceOptions, // Renamed
    fetchFunction?: FetchFunction,
  ) {
    // ... existing code ...
    this.options = options || {
      useHardcodedArtifact: false,
      useLocalArtifactForToken: false,
      useHardcodedAddresses: false,
    }
  }

  // Rename getter/setter
  public getOptions(): ContractServiceOptions {
    return { ...this.options }
  }

  public setOptions(options: ContractServiceOptions): void {
    this.options = { ...options }
    this.clearArtifactCache()
  }

  // Update all internal references from this.artifactOptions to this.options
  // e.g., in fetchAddressesForRegistry():
  //   this.artifactOptions.useHardcodedArtifact -> this.options.useHardcodedArtifact
}
```

3. Update utils.ts

```ts
// Change function signature
export const getHardcodedArtifact = async (
  contract: ContractName,
  options?: ContractServiceOptions, // Changed from ArtifactOptions
) => {
  // ... rest stays the same
}
```
