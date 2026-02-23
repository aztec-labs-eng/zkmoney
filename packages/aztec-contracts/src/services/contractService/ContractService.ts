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
import { ADDRESS_REGISTRY_URL, ARTIFACT_REGISTRY_URL } from "../../utils/constants.js"
import {
  ContractServiceOptions,
  ContractName,
  IContractServiceStorage,
  NetworkType,
  FetchFunction,
} from "./types.js"
import { DEFAULT_CONTRACTS, DEFAULT_CONTRACTS_NAME, networks } from "./constants.js"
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
  private options: ContractServiceOptions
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
   * @param options - Contract service options (includes artifact/address config and fetch function)
   * @param addressRegistryURL - URL for the address registry
   * @param artifactRegistryURL - URL for the artifact registry
   *
   * @example
   * // Browser/Node.js (uses global fetch)
   * const service = ContractService.getInstance(storage, node, pxe, network, {
   *   useHardcodedArtifact: false,
   *   useLocalArtifactForToken: false,
   * })
   *
   * @example
   * // React Native with custom fetch and hardcoded artifacts
   * import { fetch } from 'react-native-fetch-api'
   * const service = ContractService.getInstance(storage, node, pxe, network, {
   *   useHardcodedArtifact: true,
   *   useLocalArtifactForToken: true,
   *   fetchFunction: fetch,
   * })
   */
  public static getInstance(
    storage?: IContractServiceStorage,
    node?: AztecNode,
    pxe?: PXE,
    network?: NetworkType,
    artifactOptions?: ArtifactOptions,
    addressRegistryURL?: string,
    artifactRegistryURL: string = ARTIFACT_REGISTRY_URL,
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
        options,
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
    options?: ContractServiceOptions,
  ) {
    this.storage = storage
    this.node = node
    this.pxe = pxe
    this.network = network
    this.storage.switchNetwork(network)
    this.addressRegistryURL = addressRegistryURL
    this.artifactRegistryURL = artifactRegistryURL
    this.options = options || {
      useHardcodedArtifact: false,
      useLocalArtifactForToken: false,
    }
    // Use provided fetch function or default to global fetch
    this.fetch = this.options.fetchFunction || globalThis.fetch?.bind(globalThis) || fetch
  }

  /**
   * Get the currently active network
   */
  public getActiveNetwork(): NetworkType {
    return this.network
  }

  public getAddressRegistryURL(): string {
    return this.addressRegistryURL
  }

  public getArtifactRegistryURL(): string {
    return this.artifactRegistryURL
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

  public async setVersion(version: string): Promise<void> {
    await this.storage.setLocalVersion(version)
  }

  /**
   * Get the current options
   */
  public getOptions(): ContractServiceOptions {
    return { ...this.options }
  }

  /**
   * Set the options
   */
  public setOptions(options: ContractServiceOptions): void {
    this.options = { ...options }
    // Update fetch function if provided
    if (options.fetchFunction) {
      this.fetch = options.fetchFunction
    }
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
   * Fetch registry data from the Obsidion registry or use hardcoded addresses
   */
  public async fetchAddressesForRegistry(): Promise<void> {
    if (this.fetchAddressPromise) {
      return await this.fetchAddressPromise
    }

    console.log(`fetchAddressesForRegistry...`)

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
    const hasContract = DEFAULT_CONTRACTS_NAME.filter(
      (contract) =>
        contract !== DEFAULT_CONTRACTS.obsidionAccount &&
        contract !== DEFAULT_CONTRACTS.sendToEmail,
    ).every(async (contract) => await this.storage.getContractAddress(contract))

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
      return Contract.at(contractAddress, artifact, account) as unknown as ContractBase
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
    return Contract.at(contractAddress, artifact, account) as unknown as ContractBase
  }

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
    try {
      // First try to get from PXE (which has its own caching)
      const pxeInstance = await this.getContractInstanceFromPXE(address)
      if (pxeInstance) {
        return pxeInstance
      }

      // Fallback to node
      const nodeInstance = await this.getContractInstanceFromNode(address)
      if (!nodeInstance) {
        throw new Error(`Could not get contract instance for contract at ${address.toString()}`)
      }

      return nodeInstance
    } catch (error) {
      console.error(`Error getting contract instance for contract ${address.toString()}:`, error)
      throw error
    }
  }

  private async getContractInstanceFromPXE(
    address: AztecAddress,
  ): Promise<ContractInstanceWithAddress | undefined> {
    try {
      const contractInstance = await this.pxe.getContractInstance(address)
      if (contractInstance) {
        return contractInstance
      }
    } catch (error) {
      console.error(`Error getting contract instance for contract ${address.toString()}:`, error)
      throw error
    }
  }

  private async getContractInstanceFromNode(
    address: AztecAddress,
  ): Promise<ContractInstanceWithAddress | undefined> {
    try {
      const instance = await this.getContractInstanceWithAddress(address)
      // With upgradability, the current class ID is the source of truth.
      const classId = instance?.currentContractClassId || undefined

      if (!classId) {
        throw new Error(`Could not get class ID for contract at ${address}`)
      }

      return classId
    } catch (error) {
      console.error(`Error getting contract instance for contract ${address.toString()}:`, error)
      throw error
    }
    return undefined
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
  private async tryGetArtifactFromPXE(
    address: AztecAddress,
  ): Promise<ContractArtifact | undefined> {
    try {
      const contractInstance = await this.getContractInstanceFromPXE(address)

      if (contractInstance) {
        // Then get the artifact using the class ID
        const classMetadata = await this.pxe.getContractClassMetadata(
          contractInstance.currentContractClassId,
          true,
        )

        return classMetadata.artifact
      }
    } catch (error) {
      // If PXE doesn't have the artifact, we'll fall back to server fetch
      console.log(
        `Artifact not found in PXE cache for address ${address
          .toString()
          .slice(0, 6)}..., will fetch from server`,
      )
    }

    return undefined
  }

  /**
   * Core artifact fetching logic - handles both name-based and address-based lookups
   * Priority: 1) Hardcoded artifacts, 2) PXE cache, 3) Server fetch
   */
  private async fetchArtifact(options: {
    contractName?: ContractName
    address?: AztecAddress
  }): Promise<ContractArtifact> {
    const { contractName, address } = options

    // 1. Try to resolve contract name from address (if not provided)
    let resolvedName = contractName
    if (!resolvedName && address) {
      const contractAddressMap = await this.storage.getContractAddressMap()
      for (const [name, addr] of contractAddressMap.entries()) {
        if (addr.equals(address)) {
          resolvedName = name
          break
        }
      }
    }

    // 2. Hardcoded artifacts (requires contract name)
    if (this.options.useHardcodedArtifact && resolvedName) {
      console.log("using hardcoded artifact for contract", resolvedName)
      const artifact = await getHardcodedArtifact(resolvedName, this.options)
      if (artifact) return artifact
    }

    // 3. Try PXE cache (requires address)
    const resolvedAddress =
      address ?? (resolvedName ? await this.getContractAddress(resolvedName) : undefined)
    if (resolvedAddress) {
      const pxeArtifact = await this.tryGetArtifactFromPXE(resolvedAddress)
      if (pxeArtifact) return pxeArtifact
    }

    // 4. Server fetch - by name (artifact hash) or by address (class ID)
    if (resolvedName) {
      const artifactHash = await this.getArtifactHashForContract(resolvedName)
      if (artifactHash) {
        return this.getArtifactByHash(artifactHash)
      }
    }

    if (resolvedAddress) {
      const instance = await this.getContractInstanceWithAddress(resolvedAddress)
      const artifactHash = await this.getArtifactHashByClassId(instance.currentContractClassId)
      return this.getArtifactByHash(artifactHash)
    }

    throw new Error(`Cannot fetch artifact: no contract name or address provided`)
  }

  public async getArtifactForContract(contract: ContractName): Promise<ContractArtifact> {
    // Check if already cached
    const cached = this.storage.getArtifactCache().get(contract)
    if (cached) return cached

    // Create and cache promise immediately to prevent duplicate fetches
    const promise = this.fetchArtifact({ contractName: contract })
    this.storage.setArtifactCache(contract, promise)

    // Clear cache on failure so retry is possible
    promise.catch(() => this.storage.getArtifactCache().delete(contract))

    return promise
  }

  public async getArtifactForAddress(address: AztecAddress): Promise<ContractArtifact> {
    // Reverse lookup: find contract name by address
    const contractAddressMap = await this.storage.getContractAddressMap()
    for (const [name, addr] of contractAddressMap.entries()) {
      if (addr.equals(address)) {
        // Delegate to name-based method (which has its own cache)
        return this.getArtifactForContract(name)
      }
    }

    // Unknown address - fetch directly (no caching, rare case)
    return this.fetchArtifact({ address })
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
      // Check if already registered
      const contractInstanceFromPXE = await this.getContractInstanceFromPXE(contractAddress)
      if (contractInstanceFromPXE) {
        const classMetadata = await this.pxe.getContractClassMetadata(
          contractInstanceFromPXE.currentContractClassId,
          true,
        )
        if (classMetadata.artifact) {
          console.log(
            `Contract ${
              contractName ?? contractAddress.toString().slice(0, 6) + "..."
            } is already registered`,
          )
          return
        }
      }

      // Get contract instance
      const contractInstanceFromNode = await this.getContractInstanceFromNode(contractAddress)
      if (!contractInstanceFromNode) {
        throw new Error(`Contract instance not found for contract at ${contractAddress.toString()}`)
      }

      // Get artifact using unified fetchArtifact
      const artifact = await this.fetchArtifact({
        contractName,
        address: contractAddress,
      })

      // Register the contract with PXE
      await this.pxe.registerContract({
        instance: contractInstanceFromNode,
        artifact,
      })

      console.log(
        `Successfully registered contract at ${contractAddress.toString().slice(0, 6)}...`,
      )
    } catch (error) {
      console.error(`Error registering contract at ${contractAddress.toString()}:`, error)
      throw error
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

  public async forceClearAllCache(): Promise<void> {
    await this.storage.clearAll()
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
}
