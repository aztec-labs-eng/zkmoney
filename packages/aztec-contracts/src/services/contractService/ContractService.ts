//purpose of this class is to get all of the artifacts when they are needed within the app.

import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AztecNode } from "@aztec/aztec.js/node"
import { ContractBase, Contract } from "@aztec/aztec.js/contracts"
import { BaseWallet } from "@aztec/wallet-sdk/base-wallet"
import {
  CompleteAddress,
  computePartialAddress,
  ContractClassMetadata,
  ContractInstanceWithAddress,
} from "@aztec/stdlib/contract"
import { ContractArtifact, ContractArtifactSchema } from "@aztec/stdlib/abi"
import { OBSIDION_DEPLOYER_SECRET_KEY } from "../../fee/fpcDeployer.js"
import { ADDRESS_REGISTRY_URL, ARTIFACT_REGISTRY_URL } from "../../utils/constants.js"
import {
  ArtifactOptions,
  ContractName,
  IContractServiceStorage,
  NetworkType,
  FetchFunction,
} from "./types.js"
import {
  DEFAULT_CONTRACTS,
  DEFAULT_CONTRACTS_NAME,
  MYSC_CONTRACTS_DATA,
  networks,
} from "./constants.js"
import { getHardcodedArtifact } from "./utils.js"
import { type PXE } from "@aztec/pxe/server"

let isArtifactFetchInProgress: Map<string, Promise<ContractArtifact>> | null = null

/**
 * Simplified service for managing contract artifacts and instances
 */
export class ContractService {
  private node: AztecNode
  private pxe: PXE
  private network: NetworkType
  private storage: IContractServiceStorage
  private addressRegistryURL: string
  private artifactRegistryURL: string
  private contracts: ContractName[]
  private artifactOptions: ArtifactOptions
  private fetch: FetchFunction
  private classIdToArtifactHashCache: Map<string, string> = new Map()
  // Singleton instance
  private static instance: ContractService | null = null

  /**
   * Get the singleton instance of ContractService
   *
   * @param storage - Storage implementation (required)
   * @param node - Aztec node instance
   * @param pxe - PXE instance
   * @param network - Network type (testnet, sandbox, mainnet)
   * @param artifactOptions - Artifact configuration options
   * @param addressRegistryURL - URL for the address registry
   * @param artifactRegistryURL - URL for the artifact registry
   * @param contracts - List of contract names to manage
   * @param fetchFunction - Custom fetch function (useful for different environments like React Native)
   *
   * @example
   * // Browser/Node.js (uses global fetch)
   * const service = ContractService.getInstance(node, pxe, network)
   *
   * @example
   * // React Native with custom fetch
   * import { fetch } from 'react-native-fetch-api'
   * const service = ContractService.getInstance(node, pxe, network, undefined, undefined, undefined, undefined, fetch)
   *
   * @example
   * // Testing with mock fetch
   * const mockFetch = jest.fn()
   * const service = ContractService.getInstance(node, pxe, network, undefined, undefined, undefined, undefined, mockFetch)
   */
  public static getInstance(
    storage?: IContractServiceStorage,
    node?: AztecNode,
    pxe?: PXE,
    network?: NetworkType,
    artifactOptions?: ArtifactOptions,
    addressRegistryURL?: string,
    artifactRegistryURL: string = ARTIFACT_REGISTRY_URL,
    contracts: ContractName[] = [...DEFAULT_CONTRACTS_NAME],
    fetchFunction?: FetchFunction,
  ): ContractService {
    if (!ContractService.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires storage parameter")
      }
      if (!node) {
        throw new Error("First call to getInstance requires node parameter")
      }
      if (!pxe) {
        throw new Error("First call to getInstance requires pxe parameter")
      }

      // Use local registry for sandbox, remote for other networks
      const resolvedAddressRegistryURL =
        addressRegistryURL ||
        (network === "sandbox" ? "http://localhost:8081/addresses" : ADDRESS_REGISTRY_URL)

      ContractService.instance = new ContractService(
        storage,
        node,
        pxe,
        network,
        resolvedAddressRegistryURL,
        artifactRegistryURL,
        contracts,
        artifactOptions,
        fetchFunction,
      )
      console.log("ContractService instance created")
    }
    return ContractService.instance
  }

  /**
   * Reset the singleton instance (primarily for testing)
   */
  public static resetInstance(): void {
    ContractService.instance = null
  }

  private constructor(
    storage: IContractServiceStorage,
    node: AztecNode,
    pxe: PXE,
    network: NetworkType = "testnet",
    addressRegistryURL: string,
    artifactRegistryURL: string,
    contracts: ContractName[] = [...DEFAULT_CONTRACTS_NAME],
    artifactOptions?: ArtifactOptions,
    fetchFunction?: FetchFunction,
  ) {
    this.storage = storage
    this.node = node
    this.pxe = pxe
    this.network = network
    this.addressRegistryURL = addressRegistryURL
    this.artifactRegistryURL = artifactRegistryURL
    this.contracts = contracts
    this.artifactOptions = artifactOptions || {
      useHardcodedArtifact: false,
      useLocalArtifactForToken: false,
    }
    // Use provided fetch function or default to global fetch
    this.fetch = fetchFunction || globalThis.fetch?.bind(globalThis) || fetch
  }

  /**
   * Get the currently active network
   */
  public getActiveNetwork(): NetworkType {
    return this.network
  }

  public getPXE(): PXE {
    return this.pxe
  }

  public getNode(): AztecNode {
    return this.node
  }

  public getAddressRegistryURL(): string {
    return this.addressRegistryURL
  }

  public getArtifactRegistryURL(): string {
    return this.artifactRegistryURL
  }

  public getContracts(): ContractName[] {
    return this.contracts
  }

  public async getVersion(): Promise<string> {
    return await this.storage.getLocalVersion()
  }

  /**
   * Set the active network
   */
  public async setActiveNetwork(node: AztecNode, pxe: PXE, network: NetworkType): Promise<void> {
    // TODO: network validation by fetching chain id from both node and pxe
    this.node = node
    this.pxe = pxe
    this.network = network
    this.storage.switchNetwork(network)
  }

  public setAddressRegistryURL(url: string): void {
    this.addressRegistryURL = url
  }

  public setArtifactRegistryURL(url: string): void {
    this.artifactRegistryURL = url
  }

  public setContracts(contracts: ContractName[]): void {
    this.contracts = contracts
  }

  public async setVersion(version: string): Promise<void> {
    await this.storage.setLocalVersion(version)
  }

  /**
   * Get the current artifact options
   */
  public getArtifactOptions(): ArtifactOptions {
    return { ...this.artifactOptions }
  }

  /**
   * Set the artifact options
   */
  public setArtifactOptions(options: ArtifactOptions): void {
    this.artifactOptions = { ...options }
    // Clear artifact cache when options change
    this.clearArtifactCache()
  }

  /**
   * Get the current fetch function
   */
  public getFetchFunction(): FetchFunction {
    return this.fetch
  }

  /**
   * Set the fetch function (useful for testing or different environments)
   *
   * @param fetchFunction - Custom fetch function
   *
   * @example
   * // Switch to a custom fetch implementation
   * import { fetch as customFetch } from 'some-fetch-library'
   * contractService.setFetchFunction(customFetch)
   *
   * @example
   * // For testing with mocked responses
   * const mockFetch = jest.fn().mockResolvedValue({
   *   ok: true,
   *   json: () => Promise.resolve({ mockData: true })
   * })
   * contractService.setFetchFunction(mockFetch)
   */
  public setFetchFunction(fetchFunction: FetchFunction): void {
    this.fetch = fetchFunction
  }

  private fetchAddressPromise: Promise<void> | null = null

  /**
   * Fetch registry data from the Obsidion registry
   */
  public async fetchAddressesForRegistry(): Promise<void> {
    if (this.fetchAddressPromise) {
      return await this.fetchAddressPromise
    }

    console.log(`fetchAddressesForRegistry...`)

    // (useHardcodedArtifact === true && network === sandbox) means we are using local contracts and artifacts
    if (this.artifactOptions.useHardcodedArtifact && this.network === "sandbox") return

    // Create and store the promise to prevent duplicate fetches
    this.fetchAddressPromise = (async () => {
      try {
        const response = await this.fetch(`${this.addressRegistryURL}/v2/${this.network}`)

        if (!response.ok) {
          throw new Error(`Failed to fetch registry: ${response.statusText}`)
        }

        const data = await response.json()

        // The new /v2/:network endpoint returns { contractName: { address, artifactHash, version } }
        // No need to filter by version - the server handles that

        // Set the contract addresses into map
        for (const contract of this.contracts) {
          const contractData = data[contract]

          if (!contractData) {
            console.log(`No data found for contract ${contract} in registry`)
            continue
          }

          // address is a string in the new format (already filtered by network)
          const rawAddress = contractData.address
          if (rawAddress && typeof rawAddress === "string") {
            try {
              const address = AztecAddress.fromString(rawAddress)
              await this.storage.setContractAddress(contract, address)
            } catch (error) {
              console.error(`Error parsing address for ${contract}:`, error)
            }
          }

          const artifactHash = contractData.artifactHash
          if (artifactHash) {
            await this.storage.setArtifactHashCache(contract, artifactHash)
          }
        }

        // Fetch and cache classIDs for all contracts that have addresses in parallel
        // We cache the currentContractClassId to detect when contracts are upgraded
        await Promise.all(
          this.contracts.map(async (contract) => {
            const address = await this.storage.getContractAddress(contract)
            if (address) {
              try {
                const classId = await this.getCurrentClassIdForContractAddress(address)
                await this.storage.setContractClassId(contract, classId)
              } catch (error) {
                console.error(`Failed to cache classID for ${contract}:`, error)
              }
            }
          }),
        )
      } catch (error) {
        console.error("Error fetching contract registry:", error)
        // Clear the promise on error so it can be retried
        this.fetchAddressPromise = null
        throw error
      } finally {
        // Clear the promise after completion (success or failure)
        this.fetchAddressPromise = null
      }
    })()

    return await this.fetchAddressPromise
  }

  /**
   * Register a local contract address directly in the contract map
   * This is useful during tests when contracts are deployed on-the-fly
   * and need to be immediately available to other services
   */
  public async setContractAddress(name: ContractName, address: AztecAddress): Promise<void> {
    console.log(`Registering local contract "${name}" at address ${address.toString()}`)
    // Store in the contract address map
    await this.storage.setContractAddress(name, address)
  }

  private async loadContractsIfNeeded(): Promise<void> {
    const hasAnyContractAddress = (await this.storage.getContractAddressMap()).size > 0
    const hasContract = this.contracts
      .filter((contract) => contract !== "obsidionAccount" && contract !== "sendToEmail")
      .every(async (contract) => await this.storage.getContractAddress(contract))

    if (!hasAnyContractAddress || !hasContract) {
      // console.log(`Contract address map is empty, loading addresses first...`)
      await this.fetchAddressesForRegistry()
    }
  }

  public async getContractAddress(contract: ContractName): Promise<AztecAddress | undefined> {
    await this.loadContractsIfNeeded()

    // Try to use cached data first
    const contractAddress = await this.storage.getContractAddress(contract)
    if (contractAddress) {
      return contractAddress
    }

    return undefined
  }

  public async getContractAddresses(): Promise<AztecAddress[]> {
    const contractAddressMap = await this.storage.getContractAddressMap()
    return Array.from(contractAddressMap.values())
  }

  /**
   * Get a contract instance for a specific contract by name.
   * Automatically verifies the contract's classID and refreshes data if an upgrade is detected.
   */
  public async getContract(contract: ContractName, account: BaseWallet): Promise<ContractBase> {
    try {
      // Verify classID before proceeding - detect if contract has been upgraded
      const isValid = await this.verifyContractClassId(contract)
      if (!isValid) {
        // Contract has been upgraded, refresh data
        await this.refreshContractData(contract)
      }

      // Get the contract address
      const contractAddress = await this.getContractAddress(contract)

      if (!contractAddress) {
        throw new Error(`No address found for contract ${contract}`)
      }

      // Get the artifact
      const artifact = await this.getArtifactForContract(contract)

      // Create the contract instance
      return (await Contract.at(contractAddress, artifact, account)) as unknown as ContractBase
    } catch (error) {
      console.error(`Error getting contract ${contract}:`, error)
      throw error
    }
  }

  public async getContractWithArtifactAndAddress(
    contractAddress: AztecAddress,
    account: BaseWallet,
    artifact: ContractArtifact,
  ): Promise<any> {
    return (await Contract.at(contractAddress, artifact, account)) as unknown as ContractBase
  }

  // maybe not needed
  public async getContractInstance(contract: ContractName): Promise<ContractInstanceWithAddress> {
    const address = await this.getContractAddress(contract)
    if (!address) {
      throw new Error(`Could not get contract address for contract ${contract}`)
    }

    return await this.getContractInstanceWithAddress(address)
  }

  public async getContractInstanceWithAddress(
    address: AztecAddress,
  ): Promise<ContractInstanceWithAddress> {
    const instanceCache = await this.storage.getInstanceCache()
    const cachedInstance = instanceCache.get(address)
    if (cachedInstance) {
      console.log(`Using cached instance for contract at ${address}`)
      return cachedInstance
    }

    try {
      const instance = await this.node.getContract(address)

      if (!instance) {
        throw new Error(`Could not get contract instance for contract at ${address.toString()}`)
      }

      await this.storage.setInstanceCache(address, instance)
      return instance
    } catch (error) {
      console.error(`Error getting contract instance for contract ${address.toString()}:`, error)
      throw error
    }
  }

  /**
   * Get the class ID for a contract
   */
  public async getClassIdForContract(contract: ContractName): Promise<Fr> {
    // First get the address
    try {
      const address = await this.getContractAddress(contract)
      if (!address) {
        throw new Error(`No address found for contract ${contract}`)
      }
      return await this.getClassIdForContractAddress(address)
    } catch (error) {
      console.error(`Failed to get class ID for contract ${contract}:`, error)
      throw error
    }
  }

  /**
   * Get the class ID for a contract address
   */
  private async getClassIdForContractAddress(address: AztecAddress): Promise<Fr> {
    try {
      const instance = await this.getContractInstanceWithAddress(address)
      // With upgradability, the current class ID is the source of truth.
      const classId = instance?.currentContractClassId || undefined

      if (!classId) {
        throw new Error(`Could not get class ID for contract at ${address}`)
      }

      return classId
    } catch (error) {
      console.error(`Failed to get class ID for contract at ${address}:`, error)
      throw error
    }
  }

  /**
   * Get the current (potentially upgraded) class ID for a contract address.
   * This differs from getClassIdForContractAddress which returns the original class ID.
   */
  private async getCurrentClassIdForContractAddress(address: AztecAddress): Promise<Fr> {
    try {
      const instance = await this.getContractInstanceWithAddress(address)
      const classId = instance?.currentContractClassId || undefined

      if (!classId) {
        throw new Error(`Could not get current class ID for contract at ${address}`)
      }

      return classId
    } catch (error) {
      console.error(`Failed to get current class ID for contract at ${address}:`, error)
      throw error
    }
  }

  // TODO: Make sure we handle all these errors properly.
  /**
   * Verify that the cached classID matches the current classID from the node.
   * Returns true if they match or if no cached classID exists (first load).
   * Returns false if there's a mismatch (contract has been upgraded).
   *
   * @param contract - Contract name to verify
   * @param forced - If true, bypasses cache and always fetches fresh from node
   */
  private async verifyContractClassId(
    contract: ContractName,
    forced: boolean = false,
  ): Promise<boolean> {
    try {
      // Get cached classID
      const cachedClassId = await this.storage.getContractClassId(contract)

      // If not forced and no cache exists, populate cache and return true
      if (!forced && !cachedClassId) {
        const address = await this.getContractAddress(contract)
        if (!address) return false

        const classId = await this.getCurrentClassIdForContractAddress(address)
        await this.storage.setContractClassId(contract, classId)
        return true
      }

      // Get current classID from node (bypass instance cache to get fresh data)
      const address = await this.storage.getContractAddress(contract)
      if (!address) return false

      // Fetch fresh instance from node to check for upgrades
      const instance = await this.node.getContract(address)
      if (!instance) {
        console.warn(`Could not get contract instance for ${contract} at ${address.toString()}.`)
        return false // TODO: need a better way to handle this
        // if no instance, then the contract probs doesnt exist
      }

      const currentClassId = instance.currentContractClassId
      console.log("Current classId:", currentClassId?.toString())

      // If no cached classID (forced=true path), just cache the current one and return true
      if (!cachedClassId) {
        await this.storage.setContractClassId(contract, currentClassId)
        return true
      }

      // Compare using Fr.equals() method
      if (!cachedClassId.equals(currentClassId)) {
        console.warn(
          `Contract ${contract} has been upgraded! ` +
            `Cached: ${cachedClassId.toString()}, Current: ${currentClassId.toString()}`,
        )
        return false // Mismatch detected
      }

      return true // Match
    } catch (error) {
      console.error(`Error verifying classID for ${contract}:`, error)
      return true // On error, assume valid to avoid breaking transactions
    }
  }

  /**
   * Refresh contract data for a specific contract due to upgrade detection.
   * Clears cached data and refetches from registry.
   */
  private async refreshContractData(contract: ContractName): Promise<void> {
    console.log(`Refreshing contract data for ${contract} due to upgrade detection`)

    // Clear cached data for this contract
    await this.storage.removeContract(contract)

    // Refetch from registry (this will also re-cache the classID)
    await this.fetchAddressesForRegistry()
  }

  // TODO: how to optionally load hardcoded artifacts?
  // also, in sandbox, you wanna load the artifact with the class id deployed on testnet.
  // how to handle this?

  /**
   * Try to get artifact from PXE cache first before fetching from server
   */
  private async tryGetArtifactFromPXE(address: AztecAddress): Promise<ContractArtifact | null> {
    try {
      const contractMetadata = await this.pxe.getContractMetadata(address)

      if (contractMetadata.contractInstance) {
        // Then get the artifact using the class ID
        const classMetadata = await this.pxe.getContractClassMetadata(
          contractMetadata.contractInstance.currentContractClassId,
          true,
        )

        if (classMetadata.artifact) {
          // console.log(
          //   `Found artifact in PXE cache for address ${address.toString().slice(0, 6)}...`,
          // )
          return classMetadata.artifact
        }
      }
    } catch (error) {
      // If PXE doesn't have the artifact, we'll fall back to server fetch
      console.log(
        `Artifact not found in PXE cache for address ${address
          .toString()
          .slice(0, 6)}..., will fetch from server`,
      )
    }

    return null
  }

  public async getArtifactForContract(contract: ContractName): Promise<ContractArtifact> {
    // Check if already cached
    const cachedArtifactPromise = await this.storage.getArtifactCache().get(contract)
    if (cachedArtifactPromise) {
      // console.log(`Using cached artifact for ${contract}`)
      return await cachedArtifactPromise
    }

    // if useHardcodedArtifact is true, load the artifact from the local path
    if (this.artifactOptions.useHardcodedArtifact) {
      console.log("using hardcoded artifact for contract", contract)
      const artifact = await getHardcodedArtifact(contract, this.artifactOptions)
      if (!artifact) {
        throw new Error(`No hardcoded artifact found for contract ${contract}`)
      }

      await this.storage.setArtifactCache(contract, Promise.resolve(artifact))
      return artifact
    }

    try {
      // Create a new promise for fetching the artifact
      const artifactPromise = (async () => {
        try {
          // First, try to get the contract address and check PXE cache
          const contractAddress = await this.getContractAddress(contract)
          if (contractAddress) {
            const pxeArtifact = await this.tryGetArtifactFromPXE(contractAddress)
            if (pxeArtifact) {
              return pxeArtifact
            }
          }

          // If not found in PXE, fall back to server fetch
          const artifactHash = await this.getArtifactHashForContract(contract)
          if (!artifactHash) {
            throw new Error(`No artifact hash found for contract ${contract}`)
          }
          return await this.getArtifactByHash(artifactHash)
        } catch (error) {
          console.error(`Error getting artifact for contract ${contract}:`, error)
          throw error
        }
      })()

      await this.storage.setArtifactCache(contract, artifactPromise)

      return artifactPromise
    } catch (error) {
      console.error(`Error getting artifact for contract ${contract}:`, error)
      throw error
    }
  }

  // Add a cache for artifacts by address
  private artifactByAddressCache: Map<string, Promise<ContractArtifact>> = new Map()

  // how to optionally load hardcoded artifacts?
  public async getArtifactForAddress(address: AztecAddress): Promise<ContractArtifact> {
    const addressKey = address.toString()
    // Check cache first
    if (this.artifactByAddressCache.has(addressKey)) {
      return await this.artifactByAddressCache.get(addressKey)!
    }

    // Otherwise, load and cache
    const artifactPromise = (async () => {
      try {
        // Reverse lookup: find contract name by address
        const contractAddressMap = await this.storage.getContractAddressMap()
        let contractName: ContractName | undefined = undefined
        for (const [name, addr] of contractAddressMap.entries()) {
          if (addr.equals(address)) {
            contractName = name
            break
          }
        }

        // If useHardcodedArtifact and contract name found, use getHardcodedArtifact
        if (this.artifactOptions.useHardcodedArtifact && contractName) {
          const artifact = await getHardcodedArtifact(contractName, this.artifactOptions)
          if (!artifact) {
            throw new Error(`No hardcoded artifact found for contract at address ${addressKey}`)
          }
          return artifact
        }

        // First, try to get artifact from PXE cache
        const pxeArtifact = await this.tryGetArtifactFromPXE(address)
        if (pxeArtifact) {
          return pxeArtifact
        }

        // Fallback to existing logic - fetch from server
        const instance = await this.getContractInstanceWithAddress(address)
        const classId = instance.currentContractClassId
        const artifactHash = await this.getArtifactHashByClassId(classId)
        return await this.getArtifactByHash(artifactHash)
      } catch (error) {
        console.error(`Error getting artifact for address ${addressKey}:`, error)
        throw error
      }
    })()

    this.artifactByAddressCache.set(addressKey, artifactPromise)
    return artifactPromise
  }

  private async getArtifactByHash(artifactHash: string): Promise<ContractArtifact> {
    // Initialize the map if it doesn't exist
    if (!isArtifactFetchInProgress) {
      isArtifactFetchInProgress = new Map()
    }

    // Check if this artifact is already being fetched or cached
    const existingPromise = isArtifactFetchInProgress.get(artifactHash)
    if (existingPromise) {
      // console.log(`Using cached artifact promise for hash ${artifactHash}`)
      return existingPromise
    }

    console.log(
      `Getting artifact by hash ${artifactHash} from ${this.artifactRegistryURL}/${artifactHash}`,
    )

    // Create and store the fetch promise
    const fetchPromise = (async () => {
      try {
        const response = await this.fetch(`${this.artifactRegistryURL}/${artifactHash}`, {
          method: "GET",
          headers: {
            "Content-Type": "application/json",
          },
        })
        const data = await response.json()

        // Note: ContractArtifactSchema.parse() is patched at runtime in mobile app
        // See: packages/mobile/wallet-mobile/src/patches/schemaFix.ts
        const artifact = ContractArtifactSchema.parse(data)

        // Keep successful artifacts in cache - don't remove them
        return artifact
      } catch (error) {
        // Only remove failed fetches from the cache
        isArtifactFetchInProgress?.delete(artifactHash)
        throw error
      }
    })()

    isArtifactFetchInProgress.set(artifactHash, fetchPromise)
    return fetchPromise
  }

  public async getArtifactHashForContract(contract: ContractName): Promise<string | undefined> {
    const artifactHashCache = await this.storage.getArtifactHashCache()
    const hasAnyArtifactHash = artifactHashCache.size > 0
    const hasArtifactHash = artifactHashCache.has(contract)
    if (!hasAnyArtifactHash || !hasArtifactHash) {
      await this.fetchAddressesForRegistry()
    }

    const updatedCache = await this.storage.getArtifactHashCache()
    const cachedArtifactHash = updatedCache.get(contract)
    if (cachedArtifactHash) {
      // console.log(`Using cached artifact hash for ${contract}`)
      return cachedArtifactHash
    }
    return undefined
  }

  // patch: to use old artifact registry and fetch artifact by artifact hash instead of class id.
  // forced: if true, will bypass the cache and fetch from the node.
  private async getArtifactHashByClassId(classId: Fr, forced: boolean = false): Promise<string> {
    try {
      let classIdKey = classId.toString()

      if (!forced) {
        // Check cache first
        const cachedHash = this.classIdToArtifactHashCache.get(classIdKey)
        if (cachedHash) {
          return cachedHash
        }
      }

      // Fetch from node if not cached
      const contractClass = await this.node.getContractClass(classId)
      if (!contractClass || !contractClass.artifactHash) {
        throw new Error(`Could not get contract class or artifact hash for class ID ${classId}`)
      }
      const artifactHash = contractClass.artifactHash.toString()

      // Cache the result
      this.classIdToArtifactHashCache.set(classIdKey, artifactHash)

      return artifactHash
    } catch (error) {
      console.error(`Error getting artifact hash for class ID ${classId}:`, error)
      throw error
    }
  }

  /**
   * Register all contracts for the current network
   */
  public async registerAllContracts(): Promise<void> {
    // Make sure addresses are loaded
    await this.loadContractsIfNeeded()

    for (const contract of this.contracts) {
      const cachedAddress = await this.storage.getContractAddress(contract)
      if (cachedAddress) {
        try {
          await this.registerContractWithName(contract)
        } catch (error) {
          console.error(`Error registering ${contract}:`, error)
        }
      }
    }
  }

  /**
   * Register a contract with PXE
   */
  public async registerContractWithName(contract: ContractName): Promise<void> {
    console.log("registerContractWithName: ", contract)
    try {
      // Get contract address
      const contractAddress = await this.getContractAddress(contract)
      // console.log("contractAddress: ", contractAddress)
      if (!contractAddress) {
        return
      }

      await this.registerContractWithAddress(contractAddress, contract)
    } catch (error) {
      console.error(`Error registering contract ${contract}:`, error)
      throw error
    }
  }

  public async registerContractWithAddress(
    contractAddress: AztecAddress,
    contractName?: ContractName,
  ): Promise<void> {
    try {
      let classMetadata: ContractClassMetadata | null = null

      const contractMetadata = await this.pxe.getContractMetadata(contractAddress)

      const isObsidionDeployerFPC = await this.isObsidionDeployerFPC(contractAddress)

      if (contractMetadata.contractInstance) {
        classMetadata = await this.pxe.getContractClassMetadata(
          contractMetadata.contractInstance.currentContractClassId,
          true,
        )

        // if instance and artifact are present, we can skip registration unless it's obsidion deployer fpc
        if (classMetadata && classMetadata.artifact && !isObsidionDeployerFPC) {
          console.log(
            `Contract ${
              contractName ?? contractAddress.toString().slice(0, 6) + "..."
            } is already registered`,
          )
          return
        }
      }

      const contractInstance: ContractInstanceWithAddress | null =
        await this.getContractInstanceWithAddress(contractAddress)

      if (!contractInstance) {
        throw new Error(`Contract instance not found for contract at ${contractAddress.toString()}`)
      }
      // Get the artifact for this address
      let artifact: ContractArtifact
      if (contractName) {
        artifact = await this.getArtifactForContract(contractName)
      } else {
        // assert(
        //   this.network == "testnet",
        //   `Fetching artifact for class id only for contracts on ${this.network}`,
        // )
        if (this.network !== "testnet") {
          console.log(`Fetching artifact for class id only for contracts on ${this.network}`)
          return
        }
        const contractClass = await this.node.getContractClass(
          contractInstance.currentContractClassId,
        )

        if (!contractClass || !contractClass.artifactHash) {
          throw new Error(
            `No artifact hash found for contract instance ${contractInstance.currentContractClassId}`,
          )
        }
        const contractAddressMap = await this.storage.getContractAddressMap()
        const contractName = Array.from(contractAddressMap.entries()).find(([key, value]) => {
          return value.equals(contractAddress)
        })?.[0]

        if (!contractName) {
          // First try PXE cache before fetching from server
          const pxeArtifact = await this.tryGetArtifactFromPXE(contractAddress)
          if (pxeArtifact) {
            artifact = pxeArtifact
          } else {
            artifact = await this.getArtifactByHash(contractClass.artifactHash.toString())
          }
        } else {
          artifact = await this.getArtifactForContract(contractName)
        }
      }

      // Register Account if the contract is obsidionDeployerFPC
      if (isObsidionDeployerFPC) {
        await this.registerObsidionDeployerAccount(contractAddress, contractInstance)

        // if instance and artifact are present, we can skip registration obsidion deployer fpc
        if (contractMetadata.contractInstance && classMetadata?.artifact) {
          console.log(`Contract ObsidionDeployerFPC is already registered`)
          return
        }
      }

      // Register the contract with PXE
      await this.pxe.registerContract({
        instance: contractInstance,
        artifact: artifact,
      })

      console.log(
        `Successfully registered contract at ${contractAddress.toString().slice(0, 6)}...`,
      )
    } catch (error) {
      console.error(`Error registering contract at ${contractAddress.toString()}:`, error)
      throw error
    }
  }

  private async isObsidionDeployerFPC(contractAddress: AztecAddress): Promise<boolean> {
    const obsidionDeployerFPCAddress = await this.storage.getContractAddress(
      DEFAULT_CONTRACTS.obsidionDeployerFPC,
    )
    return obsidionDeployerFPCAddress?.equals(contractAddress) ?? false
  }

  /**
   * Helper to register the obsidion deployer account
   */
  // if instance not provided, which means contract is registered.
  private async registerObsidionDeployerAccount(
    address: AztecAddress,
    instance: ContractInstanceWithAddress,
  ): Promise<void> {
    console.log(`registerObsidionDeployerAccount...`)
    try {
      // Check if the account is already registered
      const registeredAccounts = await this.pxe.getRegisteredAccounts()
      if (registeredAccounts.some((acc: CompleteAddress) => acc.address.equals(address))) {
        console.log(`Account ObsidionDeployerFPC is already registered`)
        return
      }

      await this.pxe.registerAccount(
        Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
        await computePartialAddress(instance),
      )
      console.log(`Successfully registered obsidion deployer account`)
    } catch (error) {
      console.error(`Error registering obsidion deployer account:`, error)
      // Don't throw - this is not critical for sandbox mode
    }
  }

  /**
   * Register a user account contract
   */

  // TODO: stop relying on node to get contract instance, instead, reconstruct or make it a param.
  public async registerUserAccount(
    instance: ContractInstanceWithAddress,
    secretKey: Fr,
  ): Promise<void> {
    console.log("registerUserAccount...")
    try {
      const address = instance.address
      const contractMetadata = await this.pxe.getContractMetadata(address)
      if (!contractMetadata || !contractMetadata.contractInstance) {
        const artifact = await this.getArtifactForContract(DEFAULT_CONTRACTS.obsidionAccount)

        // Register the contract
        await this.pxe.registerContract({
          instance: instance,
          artifact: artifact,
        })

        console.log(
          `Successfully registered obsidion account contract at ${address
            .toString()
            .slice(0, 6)}...`,
        )
      }

      const registeredAccounts = await this.pxe.getRegisteredAccounts()
      if (!registeredAccounts.some((acc: CompleteAddress) => acc.address.equals(address))) {
        // Register the account with the private key
        const partialAddress = await computePartialAddress(instance)
        const compAddress = await CompleteAddress.fromSecretKeyAndPartialAddress(
          secretKey,
          partialAddress,
        )

        if (!compAddress.address.equals(address)) {
          throw new Error(
            `Registered account address ${compAddress.toString()} does not match expected address ${address.toString()}`,
          )
        }

        await this.pxe.registerAccount(secretKey, partialAddress)
        console.log(`Successfully registered user account at ${address.toString().slice(0, 6)}...`)
      }
    } catch (error) {
      console.error(`Error registering user account:`, error)
      throw error
    }
  }

  public async getMyscContractData(key: string): Promise<string | boolean | null> {
    const data = await this.storage.getMyscContractData()

    if (key === MYSC_CONTRACTS_DATA.obsidionDeployerFPCSigningKey && data) {
      return data.obsidionDeployerFPCSigningKey
    } else if (key === MYSC_CONTRACTS_DATA.burnerContract && data) {
      return data.burnerContract
    }

    return null
  }

  public async setMyscContractData(key: string, data: string | boolean): Promise<void> {
    let myscContractData = await this.storage.getMyscContractData()

    if (!myscContractData) {
      myscContractData = {
        obsidionDeployerFPCSigningKey: "",
        burnerContract: false,
      }
    }

    if (key === MYSC_CONTRACTS_DATA.obsidionDeployerFPCSigningKey && myscContractData) {
      myscContractData.obsidionDeployerFPCSigningKey = data as string
    } else if (key === MYSC_CONTRACTS_DATA.burnerContract && myscContractData) {
      myscContractData.burnerContract = data as boolean
    }

    if (myscContractData) {
      await this.storage.setMyscContractData(myscContractData)
    }
  }

  public async removeContract(name: ContractName): Promise<void> {
    await this.storage.removeContract(name)
    const currentNetwork = this.network

    for (const network of networks) {
      if (currentNetwork !== network) {
        this.storage.switchNetwork(network as NetworkType)
        await this.storage.removeContract(name)
      }
    }

    // switch back to the current network
    this.storage.switchNetwork(currentNetwork)
  }

  public async clearCache(): Promise<void> {
    await this.storage.clear()
    // have 1 secs delay
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }

  public async clearArtifactCache(): Promise<void> {
    await this.storage.getArtifactCache().clear()
  }

  public async clearContractAddressMap(): Promise<void> {
    await this.storage.clearContractAddressMap()
  }

  public async clearInstanceCache(): Promise<void> {
    const instanceCache = await this.storage.getInstanceCache()
    instanceCache.clear()
  }

  public async forceClearAllCache(): Promise<void> {
    await this.storage.clearAll()
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
}
