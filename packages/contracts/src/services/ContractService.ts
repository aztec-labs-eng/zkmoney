//purpose of this class is to get all of the artifacts when they are needed within the app.

import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AztecNode } from "@aztec/aztec.js/node"
import { ContractBase, Contract } from "@aztec/aztec.js/contracts"
import { BaseWallet } from "@aztec/wallet-sdk/base-wallet"
import {
  CompleteAddress,
  computePartialAddress,
  ContractInstanceWithAddress,
  ContractInstancePreimageWithAddress,
  computeArtifactHash,
} from "@aztec/stdlib/contract"
import { deriveKeys } from "@aztec/stdlib/keys"
import { ContractArtifact, ContractArtifactSchema } from "@aztec/stdlib/abi"
import {
  ADDRESS_REGISTRY_URL,
  ARTIFACT_REGISTRY_URL,
  DEFAULT_CONTRACTS,
  DEFAULT_CONTRACTS_NAME,
  Network,
  SERVICE_PORTS,
} from "@obsidion/core/constants"
import type {
  ContractServiceOptions,
  ContractName,
  IContractServiceStorage,
  FetchFunction,
  OxideEnvProfile,
  OxideEnvTuple,
} from "@obsidion/core/types"
import { requireNonZeroL1Address } from "@obsidion/core/oxide"
import { getHardcodedArtifact, registerContractInPXE } from "./utils.js"
import { OxideEnvRegistryClient, resolveOxideEnvProfile } from "./OxideEnvRegistryClient.js"
import type { PXE } from "@aztec/pxe/client/lazy"

let isArtifactFetchInProgress: Map<string, Promise<ContractArtifact>> | null = null

/**
 * Simplified service for managing contract artifacts and instances
 */
/**
 * Thrown when the account contract instance derived for registration doesn't
 * match the account's stored address — i.e. the running build's account
 * bytecode (class id) differs from the version the account was created with, so
 * deriving from it would target a different, empty address and strand the user's
 * funds (ULT-189). A typed error so the boot path can route to a recovery flow
 * ("install the matching wallet version") instead of silently swallowing it.
 */
export class AccountArtifactDriftError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AccountArtifactDriftError"
  }
}

export class ContractService {
  private node: AztecNode
  private pxe: PXE
  private network: Network
  private storage: IContractServiceStorage
  private addressRegistryURL: string
  private artifactRegistryURL: string
  /** One refetch per boot when a known contract misses the cached address map. */
  private missRefetchDone = false
  private options: ContractServiceOptions
  private fetch: FetchFunction
  // Oxide env-registry overlay: profile resolved at construction; client is
  // lazy (construction never fetches) and owns the applied tuple. Reads
  // overlay oxide-owned values at READ TIME — storage always keeps raw
  // registry values, so resetInstance()/manifest-down launches can never
  // serve persisted-but-stale oxide data as registry truth.
  private oxideProfile: OxideEnvProfile | null = null
  private oxideClient: OxideEnvRegistryClient | null = null
  // Singleton instance
  private static instance: ContractService | null = null

  /**
   * Get the singleton instance of ContractService
   *
   * @param storage - Storage implementation (required)
   * @param node - Aztec node instance
   * @param pxe - PXE instance
   * @param network - Network (testnet, sandbox, mainnet)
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
  /**
   * Get or create the singleton instance.
   *
   * For lightweight use (e.g. fetching L1 addresses from the registry),
   * only `network` is required — `storage`, `node`, and `pxe` can be
   * omitted. Methods that interact with L2 contracts will throw at call
   * time if these deps are missing.
   */
  public static getInstance(
    storage?: IContractServiceStorage,
    node?: AztecNode,
    pxe?: PXE,
    network?: Network,
    options?: ContractServiceOptions,
    addressRegistryURL?: string,
    artifactRegistryURL: string = ARTIFACT_REGISTRY_URL,
  ): ContractService {
    if (ContractService.instance) {
      return ContractService.instance
    }

    // First call creates the singleton — callers that only need L1 addresses
    // can omit storage/node/pxe. Full L2 callers must provide all three.
    if (!storage && !network) {
      throw new Error("First call to getInstance requires at least storage or network parameter")
    }

    // Distinguish "caller didn't pass" (undefined → fall back to defaults) from
    // "caller explicitly passed empty" ("" → honor, disables remote registry
    // auto-fetch in fetchAddressesForRegistry). The deploy script relies on the
    // latter to avoid polluting local storage with stale remote addresses.
    const resolvedAddressRegistryURL =
      addressRegistryURL !== undefined
        ? addressRegistryURL
        : network === Network.SANDBOX
        ? `http://localhost:${SERVICE_PORTS.addressRegistry}/addresses`
        : ADDRESS_REGISTRY_URL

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
    return ContractService.instance
  }

  /**
   * Reset the singleton instance (primarily for testing).
   * Disposes the outgoing instance's oxide client so no retry timer or
   * subscription outlives its instance (the relayer's boot does a
   * build-read-reset-rebuild dance; tests reset constantly).
   */
  public static resetInstance(): void {
    ContractService.instance?.oxideClient?.dispose()
    ContractService.instance = null
  }

  /**
   * Adopt an externally-built instance as the singleton. The generation seam:
   * on a v4-canonical device the platform builds the v4 ContractService (from
   * the frozen v4 sdk, with v4 artifacts + node/PXE) and installs it here, so
   * every `getInstance()` caller in the current stack — TokenService /
   * ServiceBase registration, useAsset, etc. — operates on v4 data instead of
   * loading v5 artifacts against a v4 node (which fails the bb VK size check).
   * Idempotent-ish: a later `getInstance(...)` with args won't recreate while
   * this is set.
   */
  public static adoptInstance(instance: ContractService): void {
    ContractService.instance = instance
  }

  private constructor(
    storage: IContractServiceStorage | undefined,
    node: AztecNode | undefined,
    pxe: PXE | undefined,
    network: Network = Network.TESTNET,
    addressRegistryURL: string,
    artifactRegistryURL: string,
    options?: ContractServiceOptions,
  ) {
    this.storage = storage!
    this.node = node!
    this.pxe = pxe!
    this.network = network
    this.addressRegistryURL = addressRegistryURL
    this.artifactRegistryURL = artifactRegistryURL
    this.options = options || {
      useHardcodedArtifact: false,
      useLocalArtifactForToken: false,
    }
    // Use provided fetch function or default to global fetch
    this.fetch = this.options.fetchFunction || globalThis.fetch?.bind(globalThis) || fetch
    this.oxideProfile = resolveOxideEnvProfile(
      network,
      this.options.oxideEnvProfile,
      this.addressRegistryURL,
    )
  }

  /**
   * The oxide env-registry client for this instance, or null when no profile
   * applies (sandbox, deploy mode, explicit opt-out). Construction is lazy and
   * never fetches — consumers drive the lifecycle via initialize() (front-core
   * provider, relayer boot) and refresh() (failure / foreground / interval
   * triggers). Direct tuple consumers (TEE connect paths) must take enclaveUrl
   * AND portal from ONE getCurrentTuple() snapshot. On mainnet the client
   * enforces the strict prod manifest schema + fatal same-sha gitSha
   * (requireProdSchema) so a wrong manifest fails closed rather than degrading
   * to empty registry rows with real funds.
   */
  public getOxideClient(): OxideEnvRegistryClient | null {
    if (!this.oxideProfile) return null
    if (!this.oxideClient) {
      this.oxideClient = new OxideEnvRegistryClient({
        profile: this.oxideProfile,
        fetchFunction: this.fetch,
        storage: this.storage ?? undefined,
        requireProdSchema: this.network === Network.MAINNET,
      })
    }
    return this.oxideClient
  }

  /**
   * Resolve the currently applicable oxide tuple for read-time overlays.
   * Ensures the client lifecycle has started (idempotent, never throws) so
   * boot-time readers that never call initialize() themselves — ens-gateway,
   * email-registry's jwk-cron — still inherit manifest values per process
   * start. No profile → null without constructing anything (sandbox path
   * stays byte-for-byte identical to pre-overlay behavior).
   */
  private async resolveOxideTuple(): Promise<OxideEnvTuple | null> {
    if (!this.oxideProfile) return null
    const client = this.getOxideClient()!
    await client.initialize()
    return client.getCurrentTuple()
  }

  /** Overlay value for a contract name, or undefined when none applies. */
  private async oxideOverlayAddress(contract: ContractName): Promise<AztecAddress | undefined> {
    if (contract !== DEFAULT_CONTRACTS.assertedToken) {
      return undefined
    }
    const tuple = await this.resolveOxideTuple()
    return tuple ? AztecAddress.fromStringUnsafe(tuple.l2Token) : undefined
  }

  public getNetwork(): Network {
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
  private registryData: Record<string, any> | null = null

  // S3+CloudFront layout (per backend-dossier-alpha §A.4): when ADDRESS_REGISTRY_URL
  // ends in `/latest.json` the URL is a pointer `{ version: "x.y.z" }`, and the actual
  // registry payload lives next to it at `<base>/<version>.json`. Any other URL shape
  // (legacy Express endpoint, or a direct pin to `<base>/<version>.json`) is fetched
  // unchanged — both paths return the same whole-map JSON shape downstream.
  private async resolveRegistryFetchUrl(url: string): Promise<string> {
    if (!url.endsWith("/latest.json")) return url

    const response = await this.fetch(url)
    if (!response.ok) {
      throw new Error(`Failed to fetch registry pointer: ${response.statusText}`)
    }
    const ptr = (await response.json()) as { version?: unknown }
    if (typeof ptr?.version !== "string" || ptr.version.length === 0) {
      throw new Error(
        `Malformed registry pointer at ${url}: expected { version: string }, got ${JSON.stringify(
          ptr,
        )}`,
      )
    }
    const base = url.slice(0, -"/latest.json".length)
    return `${base}/${ptr.version}.json`
  }

  /**
   * Fetch registry data from the Obsidion registry or use hardcoded addresses
   */
  public async fetchAddressesForRegistry(): Promise<void> {
    // When the caller explicitly sets addressRegistryURL to "" they're saying
    // "the local storage is the source of truth — do not reach out to a remote
    // registry." The deploy script needs this: auto-fetching from the canonical
    // HTTPS registry during a fresh deploy pulls in stale addresses from a
    // previous chain version and the deploy then "skips" contracts that aren't
    // actually on-chain, leaving the registry inconsistent.
    if (!this.addressRegistryURL) {
      return
    }

    if (this.fetchAddressPromise) {
      return await this.fetchAddressPromise
    }

    console.log(`fetchAddressesForRegistry...`)

    // Create and store the promise to prevent duplicate fetches
    this.fetchAddressPromise = (async () => {
      try {
        const resolvedUrl = await this.resolveRegistryFetchUrl(this.addressRegistryURL)
        const response = await this.fetch(resolvedUrl)

        if (!response.ok) {
          throw new Error(`Failed to fetch registry: ${response.statusText}`)
        }

        const data = await response.json()
        this.registryData = data
        const contractsData = data[await this.storage.getLocalVersion()]
        // console.log("contractsData: ", contractsData)
        if (!contractsData) {
          // throw new Error(`No data found for version ${this.storage.getLocalVersion()} in registry`)
          console.log(
            `No data found for version ${await this.storage.getLocalVersion()} in registry`,
          )
          return
        }

        // Set the contract addresses into map
        for (const contract of DEFAULT_CONTRACTS_NAME) {
          const contractData = contractsData[contract]
          if (!contractData) continue

          if (!contractData) {
            console.log(`No data found for contract ${contract} in registry`)
            continue
          }

          // address is a nested object in the registry
          const rawAddress = contractData.address?.[this.network]
          // console.log("rawAddress: ", rawAddress, "for", contract, "on network", this.network)
          if (rawAddress && typeof rawAddress === "string") {
            try {
              const address = AztecAddress.fromStringUnsafe(rawAddress)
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
   * Get L1 contract addresses (token, portal, factory, resolver) for the current network.
   * `token`/`portal` are oxide-owned: when an oxide tuple resolves they come
   * from the manifest (read-time overlay). `factory`/`resolver` are
   * obsidion-owned, absent from the manifest, and always come from the
   * registry. No tuple (sandbox / manifest down with no cache) → raw registry
   * values, whole-source — except mainnet, which fails closed when those raw
   * values are the empty placeholders (no valid deployment to boot against).
   */
  public async getL1Addresses(): Promise<{
    token: string
    portal: string
    factory: string
    resolver: string
  }> {
    const l1 = await this.getRegistryL1Addresses()
    const tuple = await this.resolveOxideTuple()
    if (!tuple) {
      if (this.network === Network.MAINNET) {
        // No oxide tuple and the registry values are the empty/zero placeholders →
        // refuse to boot flows against them (all-zero is truthy, so a plain regex
        // would let it through).
        requireNonZeroL1Address(l1.token, "mainnet L1 token")
        requireNonZeroL1Address(l1.portal, "mainnet L1 portal")
      }
      return l1
    }
    return {
      token: tuple.token,
      portal: tuple.portal,
      factory: l1.factory,
      resolver: l1.resolver,
    }
  }

  /**
   * Pre-overlay L1 addresses, straight from the registry JSON — the
   * comparison anchor for reconciliation/roll detection. Most callers want
   * getL1Addresses() instead.
   */
  public async getRegistryL1Addresses(): Promise<{
    token: string
    portal: string
    factory: string
    resolver: string
  }> {
    if (!this.registryData) {
      await this.fetchAddressesForRegistry()
    }
    // L1 addresses are versioned (registry[version].l1Addresses[network]) so v4/v5 coexist; fall
    // back to the legacy top-level slot for pre-versioning registry files.
    const version = await this.storage.getLocalVersion()
    const l1 =
      (this.registryData as any)?.[version]?.l1Addresses?.[this.network] ??
      this.registryData?.l1Addresses?.[this.network]
    if (!l1) {
      throw new Error(
        `No L1 addresses found for network "${this.network}" (version "${version}") in registry`,
      )
    }
    return {
      token: l1.token,
      portal: l1.portal,
      factory: l1.factory,
      resolver: l1.resolver,
    }
  }

  /**
   * Register a local contract address directly in the contract map
   * This is useful during tests when contracts are deployed on-the-fly
   * and need to be immediately available to other services
   */
  public async setContractAddress(name: ContractName, address: AztecAddress): Promise<void> {
    // Store in the contract address map
    await this.storage.setContractAddress(name, address)
  }

  private async loadContractsIfNeeded(): Promise<void> {
    const hasAnyContractAddress = (await this.storage.getContractAddressMap()).size > 0
    const hasContract = DEFAULT_CONTRACTS_NAME.filter(
      (contract) => contract !== DEFAULT_CONTRACTS.paylinkEmail,
    ).every(async (contract) => await this.storage.getContractAddress(contract))

    if (!hasAnyContractAddress || !hasContract) {
      // console.log(`Contract address map is empty, loading addresses first...`)
      await this.fetchAddressesForRegistry()
    }
  }

  public async getContractAddress(contract: ContractName): Promise<AztecAddress | undefined> {
    await this.loadContractsIfNeeded()

    // Oxide-owned contracts (assertedToken/BOLD → manifest l2Token) are
    // overlaid at read time; storage keeps the raw registry value (it is the
    // pre-overlay comparison anchor — see getRegistryContractAddress).
    const overlay = await this.oxideOverlayAddress(contract)
    if (overlay) {
      return overlay
    }

    // Try to use cached data first
    const contractAddress = await this.storage.getContractAddress(contract)
    if (contractAddress) {
      return contractAddress
    }

    // Miss with a non-empty map: the stored map may predate a contract added to
    // the registry later (loadContractsIfNeeded fetches only when the map is
    // EMPTY). Refetch once per boot, then retry.
    if (!this.missRefetchDone) {
      this.missRefetchDone = true
      await this.fetchAddressesForRegistry()
      return (await this.storage.getContractAddress(contract)) ?? undefined
    }

    return undefined
  }

  /**
   * Pre-overlay contract address, straight from storage (raw registry
   * values) — the comparison anchor for reconciliation and the
   * patch-version-bump check. Most callers want getContractAddress() instead.
   */
  public async getRegistryContractAddress(
    contract: ContractName,
  ): Promise<AztecAddress | undefined> {
    await this.loadContractsIfNeeded()
    return (await this.storage.getContractAddress(contract)) ?? undefined
  }

  public async getContractAddresses(): Promise<AztecAddress[]> {
    const contractAddressMap = await this.storage.getContractAddressMap()
    const tuple = await this.resolveOxideTuple()
    if (!tuple) {
      return Array.from(contractAddressMap.values())
    }
    // Same read-time substitution as getContractAddress — no consumer
    // iterating all addresses may see a mixed raw/overlaid view.
    const overlaid = AztecAddress.fromStringUnsafe(tuple.l2Token)
    return Array.from(contractAddressMap.entries()).map(([name, address]) =>
      name === DEFAULT_CONTRACTS.assertedToken ? overlaid : address,
    )
  }

  /**
   * Get a contract instance for a specific contract by name
   */
  public async getContract(contract: ContractName, account: BaseWallet): Promise<ContractBase> {
    try {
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
      // First try to get from PXE (which has its own caching). PXE stores the
      // address preimage only; the wallet's contracts are never upgraded, so
      // the original class id is also the current one.
      const pxeInstance = await this.getContractInstanceFromPXE(address)
      if (pxeInstance) {
        return { ...pxeInstance, currentContractClassId: pxeInstance.originalContractClassId }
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
  ): Promise<ContractInstancePreimageWithAddress | undefined> {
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
      const contractInstance = await this.node.getContract(address)
      if (contractInstance) {
        return contractInstance
      }
    } catch (error) {
      console.error(`Error getting contract instance for contract ${address.toString()}:`, error)
      throw error
    }
    return undefined
  }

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
        return await this.pxe.getContractArtifact(contractInstance.originalContractClassId)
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

  /**
   * Override the cached artifact for a contract. Useful in tests after
   * patching and recompiling a contract with hardcoded addresses.
   */
  public overrideArtifact(contract: ContractName, artifact: ContractArtifact): void {
    this.storage.setArtifactCache(contract, Promise.resolve(artifact))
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

  private async getArtifactHashByClassId(classId: Fr): Promise<string> {
    try {
      // New API: getContractClassMetadata no longer takes includeArtifact flag or returns contractClass
      // We need to fetch the contract class directly from the node
      const contractClass = await this.node.getContractClass(classId)
      if (!contractClass || !contractClass.artifactHash) {
        throw new Error(`Could not get contract class or artifact hash for class ID ${classId}`)
      }
      const artifactHash = contractClass.artifactHash
      return artifactHash.toString()
    } catch (error) {
      console.error(`Error getting artifact hash for class ID ${classId}:`, error)
      throw error
    }
  }

  /**
   * Register a contract with PXE
   */
  public async registerContractWithName(contract: ContractName): Promise<void> {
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
        const artifact = await this.pxe.getContractArtifact(
          contractInstanceFromPXE.originalContractClassId,
        )
        if (artifact) {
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

      // ⚠️ TEMP DIAGNOSTIC (dual-generation artifact debugging) — revert after.
      const diagArtifactHash = await computeArtifactHash(artifact)
        .then((h) => h.toString())
        .catch((e) => `unavailable (${e instanceof Error ? e.message : e})`)
      console.log(
        `[ContractService] registering ${contractName ?? "?"} at ${contractAddress.toString()}\n` +
          `  artifact.name=${artifact.name}\n` +
          `  computed artifactHash=${diagArtifactHash}\n` +
          `  instance class=${contractInstanceFromNode.currentContractClassId.toString()}`,
      )

      await registerContractInPXE(this.pxe, contractInstanceFromNode, artifact)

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
    contractName?: ContractName,
  ): Promise<void> {
    console.log("registerUserAccount...")
    try {
      const address = instance.address

      // Check if contract instance is already registered in PXE
      const existingInstance = await this.getContractInstanceFromPXE(address)

      if (!existingInstance) {
        const artifact = await this.getArtifactForContract(
          contractName ?? DEFAULT_CONTRACTS.obsidionAccountAlpha,
        )

        await registerContractInPXE(this.pxe, instance, artifact)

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
          throw new AccountArtifactDriftError(
            `Registered account address ${compAddress.toString()} does not match expected address ${address.toString()} — ` +
              `the account's stored address was derived from a different account-contract class id than this build bundles. ` +
              `Deriving from the current artifact would strand the account's funds; install the matching wallet version.`,
          )
        }

        const keys = await deriveKeys(secretKey)
        await this.pxe.registerAccount(
          {
            masterNullifierHidingSecretKey: keys.masterNullifierHidingSecretKey,
            masterIncomingViewingSecretKey: keys.masterIncomingViewingSecretKey,
            masterOutgoingViewingSecretKey: keys.masterOutgoingViewingSecretKey,
            masterTaggingSecretKey: keys.masterTaggingSecretKey,
            masterMessageSigningPublicKey: keys.masterMessageSigningPublicKey,
            masterFallbackPublicKey: keys.masterFallbackPublicKey,
          },
          partialAddress,
        )
        console.log(`Successfully registered user account at ${address.toString().slice(0, 6)}...`)
      }
    } catch (error) {
      console.error(`Error registering user account:`, error)
      throw error
    }
  }

  public async removeContract(name: ContractName): Promise<void> {
    await this.storage.removeContract(name)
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
