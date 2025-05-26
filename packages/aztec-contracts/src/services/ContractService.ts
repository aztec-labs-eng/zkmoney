//purpose of this class is to get all of the artifacts when they are needed within the app.

import {
  AztecNode,
  Fr,
  PXE,
  AztecAddress,
  ContractBase,
  AccountWallet,
  Contract,
  NoirCompiledContract,
} from "@aztec/aztec.js"
import { ContractArtifact, ContractArtifactSchema, loadContractArtifact } from "@aztec/stdlib/abi"
import { computePartialAddress, ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import { OBSIDION_DEPLOYER_SECRET_KEY } from "../fee/feeJuiceDeployer.js"
import {
  ADDRESS_REGISTRY_URL,
  ARTIFACT_REGISTRY_URL,
  TESTNET_NODE_URL,
} from "../utils/constants.js"
import { assert } from "ts-essentials"

// TODOO: fallback to fetch artifact hash from on-chain in case server doesnt work
// tho this assumes that address is stored in local storage... mb not really usefull

// Registry response interface
interface ContractRegistry {
  [network: string]: {
    obsidionDeployerFPC: string
    webauthnModule: string
    devModule: string
    ETH: string
    DAI: string
    USDC: string
    fpcAddress: string
    emailRegistry: string
    identityRegistry: string
    [key: string]: string
  }
}

interface MyscContractData {
  obsidionDeployerFPCSigningKey: string
  burnerContract: boolean
}

type NetworkType = "testnet" | "sandbox"
type ArtifactType = "hardcoded" | "remote"
type GetArtifactOptions = {
  type: ArtifactType
  hardcodeArtifactPath?: string
}

// IContractServiceStorage.ts
export interface IContractServiceStorage {
  switchNetwork(network: NetworkType): void
  getArtifactCache(): Map<ContractName, Promise<ContractArtifact>>
  setArtifactCache(contract: ContractName, artifactPromise: Promise<ContractArtifact>): void
  getContractAddressMap(): Map<ContractName, AztecAddress>
  getContractAddress(name: ContractName): AztecAddress | null
  getInstanceCache(): Map<AztecAddress, ContractInstanceWithAddress>
  setContractAddress(name: ContractName, address: AztecAddress): void
  setInstanceCache(address: AztecAddress, instance: ContractInstanceWithAddress): void
  // getAddressesFromRegistry(): ContractRegistry | null
  // setAddressesToRegistry(data: ContractRegistry): void
  getMyscContractData(): MyscContractData | null
  setMyscContractData(data: MyscContractData): void
  getArtifactHashCache(): Map<ContractName, string>
  setArtifactHashCache(name: ContractName, hash: string): void
  clearContractAddressMap(): void
  clear(): void
}

// NodeContractServiceStorage.ts
export class NodeContractServiceStorage implements IContractServiceStorage {
  // top‐level maps, keyed by network
  private artifactHashCache = new Map<ContractName, string>()
  private instanceCache = new Map<NetworkType, Map<AztecAddress, ContractInstanceWithAddress>>()
  private contractAddressMap = new Map<NetworkType, Map<ContractName, AztecAddress>>()
  private artifactCache = new Map<NetworkType, Map<ContractName, Promise<ContractArtifact>>>()
  // private addressRegistryData = new Map<NetworkType, ContractRegistry>()
  private myscContractData = new Map<NetworkType, MyscContractData>()

  constructor(private network: NetworkType = "testnet") {}

  public switchNetwork(network: NetworkType) {
    this.network = network
  }

  //––– Helpers to lazily initialize per-network maps –––
  private ensureArtifactCache(): Map<ContractName, Promise<ContractArtifact>> {
    if (!this.artifactCache.has(this.network)) {
      this.artifactCache.set(this.network, new Map())
    }
    return this.artifactCache.get(this.network)!
  }

  private ensureAddressMap(): Map<ContractName, AztecAddress> {
    if (!this.contractAddressMap.has(this.network)) {
      this.contractAddressMap.set(this.network, new Map())
    }
    return this.contractAddressMap.get(this.network)!
  }

  private ensureInstanceCache(): Map<AztecAddress, ContractInstanceWithAddress> {
    if (!this.instanceCache.has(this.network)) {
      this.instanceCache.set(this.network, new Map())
    }
    return this.instanceCache.get(this.network)!
  }

  //--- Artifact Hash Cache –––
  getArtifactHashCache(): Map<ContractName, string> {
    return this.artifactHashCache
  }
  setArtifactHashCache(name: ContractName, hash: string): void {
    this.artifactHashCache.set(name, hash)
  }

  //––– Artifact cache –––
  getArtifactCache(): Map<ContractName, Promise<ContractArtifact>> {
    return this.ensureArtifactCache()
  }
  setArtifactCache(name: ContractName, artifactPromise: Promise<ContractArtifact>): void {
    this.ensureArtifactCache().set(name, artifactPromise)
  }

  //––– Address map –––
  getContractAddressMap(): Map<ContractName, AztecAddress> {
    return this.ensureAddressMap()
  }
  getContractAddress(name: ContractName): AztecAddress | null {
    return this.ensureAddressMap().get(name) ?? null
  }
  setContractAddress(name: ContractName, address: AztecAddress): void {
    this.ensureAddressMap().set(name, address)
  }
  clearContractAddressMap(): void {
    this.ensureAddressMap().clear()
  }

  //––– Instance cache –––
  getInstanceCache(): Map<AztecAddress, ContractInstanceWithAddress> {
    return this.ensureInstanceCache()
  }
  setInstanceCache(address: AztecAddress, instance: ContractInstanceWithAddress): void {
    this.ensureInstanceCache().set(address, instance)
  }
  // //––– Registry data –––
  // getAddressesFromRegistry(): ContractRegistry | null {
  //   return this.addressRegistryData.get(this.network) ?? null
  // }
  // setAddressesToRegistry(data: ContractRegistry): void {
  //   this.addressRegistryData.set(this.network, data)
  // }

  getMyscContractData(): MyscContractData | null {
    return this.myscContractData.get(this.network) ?? null
  }
  setMyscContractData(data: MyscContractData): void {
    this.myscContractData.set(this.network, data)
  }

  //––– Clear everything for *this* network –––
  clear(): void {
    this.artifactHashCache.clear()
    this.ensureArtifactCache().clear()
    this.ensureAddressMap().clear()
    this.ensureInstanceCache().clear()
    // this.addressRegistryData.delete(this.network)
    this.myscContractData.delete(this.network)
  }
}

// BrowserContractServiceStorage.ts
type NetworkMap<T> = Record<NetworkType, Record<string, T>>

export class BrowserContractServiceStorage implements IContractServiceStorage {
  // private contractAddressMap: Map<NetworkType, Map<ContractName, AztecAddress>> = new Map()
  private artifactCache = new Map<NetworkType, Map<ContractName, Promise<ContractArtifact>>>()
  private readonly STORAGE_KEYS = {
    ARTIFACT_HASH: "obsidion_contracts_artifact_hash",
    INSTANCES: "obsidion_contracts_instances",
    ADDRESSES: "obsidion_contracts_addresses",
    MYSC: "obsidion_contracts_mysc",
  }

  constructor(private network: NetworkType = "testnet") {}

  public switchNetwork(network: NetworkType) {
    this.network = network
  }

  //––– Generic helpers to load/save a network-map from localStorage –––
  private loadMap<T>(key: keyof typeof this.STORAGE_KEYS): Record<string, T> {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEYS[key])
      if (!raw) return {}
      const all = JSON.parse(raw) as NetworkMap<T>
      return (all[this.network] as Record<string, T>) ?? {}
    } catch (e) {
      console.warn(`Error loading ${key} for ${this.network}:`, e)
      return {}
    }
  }

  private saveMap<T>(
    key: keyof typeof this.STORAGE_KEYS,
    mapForThisNetwork: Record<string, T>,
  ): void {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEYS[key])
      const all = raw ? (JSON.parse(raw) as NetworkMap<T>) : ({} as NetworkMap<T>)
      all[this.network] = mapForThisNetwork
      localStorage.setItem(this.STORAGE_KEYS[key], JSON.stringify(all))
    } catch (e) {
      console.warn(`Error saving ${key} for ${this.network}:`, e)
    }
  }

  // private ensureAddressMap(): Map<ContractName, AztecAddress> {
  //   if (!this.contractAddressMap.has(this.network)) {
  //     this.contractAddressMap.set(this.network, new Map())
  //   }
  //   return this.contractAddressMap.get(this.network)!
  // }

  private ensureArtifactCache(): Map<ContractName, Promise<ContractArtifact>> {
    if (!this.artifactCache.has(this.network)) {
      this.artifactCache.set(this.network, new Map())
    }
    return this.artifactCache.get(this.network)!
  }

  //––– Artifact cache –––
  getArtifactCache(): Map<ContractName, Promise<ContractArtifact>> {
    return this.ensureArtifactCache()
  }
  setArtifactCache(name: ContractName, artifactPromise: Promise<ContractArtifact>): void {
    this.ensureArtifactCache().set(name, artifactPromise)
  }

  // //––– Address map –––
  // getContractAddressMap(): Map<ContractName, AztecAddress> {
  //   return this.ensureAddressMap()
  // }
  // getContractAddress(name: ContractName): AztecAddress | null {
  //   return this.ensureAddressMap().get(name) ?? null
  // }
  // setContractAddress(name: ContractName, address: AztecAddress): void {
  //   this.ensureAddressMap().set(name, address)
  // }
  // clearContractAddressMap(): void {
  //   this.ensureAddressMap().clear()
  // }
  //––– Address map –––
  getContractAddressMap(): Map<ContractName, AztecAddress> {
    const obj = this.loadMap<string>("ADDRESSES")
    return new Map(
      Object.entries(obj).map(([name, address]) => [
        name as ContractName,
        AztecAddress.fromString(address),
      ]),
    )
  }
  getContractAddress(name: ContractName): AztecAddress | null {
    const obj = this.loadMap<string>("ADDRESSES")
    return obj[name] ? AztecAddress.fromString(obj[name]) : null
  }
  setContractAddress(name: ContractName, address: AztecAddress): void {
    const obj = this.loadMap<string>("ADDRESSES")
    obj[name] = address.toString()
    this.saveMap("ADDRESSES", obj)
  }
  clearContractAddressMap(): void {
    this.saveMap("ADDRESSES", {})
  }

  //––– Instances –––
  getInstanceCache(): Map<AztecAddress, ContractInstanceWithAddress> {
    const obj = this.loadMap<ContractInstanceWithAddress>("INSTANCES")
    return new Map(
      Object.entries(obj).map(([address, instance]) => [
        AztecAddress.fromString(address),
        instance,
      ]),
    )
  }

  setInstanceCache(address: AztecAddress, instance: ContractInstanceWithAddress): void {
    const obj = this.loadMap<ContractInstanceWithAddress>("INSTANCES")
    obj[address.toString()] = instance
    this.saveMap("INSTANCES", obj)
  }

  // //––– Registry Data –––
  // getAddressesFromRegistry(): ContractRegistry | null {
  //   try {
  //     const raw = localStorage.getItem(this.STORAGE_KEYS.ADDRESSES)
  //     if (!raw) return null
  //     const all = JSON.parse(raw) as ContractRegistry
  //     return all ?? null
  //   } catch (e) {
  //     console.warn("Error loading addresses data:", e)
  //     return null
  //   }
  // }

  // setAddressesToRegistry(data: ContractRegistry): void {
  //   console.log("store →", data)
  //   const serialized = JSON.stringify(data)
  //   localStorage.setItem(this.STORAGE_KEYS.ADDRESSES, serialized)
  //   console.log("saved registry:", serialized)
  // }

  //---Artifact Hash Cache –––
  getArtifactHashCache(): Map<ContractName, string> {
    return new Map(Object.entries(this.loadMap<string>("ARTIFACT_HASH"))) as Map<
      ContractName,
      string
    >
  }
  setArtifactHashCache(name: ContractName, hash: string): void {
    const obj = this.loadMap<string>("ARTIFACT_HASH")
    obj[name] = hash
    this.saveMap("ARTIFACT_HASH", obj)
  }

  //––– Mysc Contract Data –––
  getMyscContractData(): MyscContractData | null {
    const obj = this.loadMap<MyscContractData>("MYSC")
    return obj[this.network] ?? null
  }

  setMyscContractData(data: MyscContractData): void {
    const obj = this.loadMap<MyscContractData>("MYSC")
    obj[this.network] = data
    this.saveMap("MYSC", obj)
  }

  //––– Clear everything for *this* network –––
  clear() {
    try {
      this.saveMap<string>("ARTIFACT_HASH", {})
      this.saveMap<ContractInstanceWithAddress>("INSTANCES", {})
      // try {
      //   const raw = localStorage.getItem(this.STORAGE_KEYS.ADDRESSES)
      //   const all = raw
      //     ? (JSON.parse(raw) as Record<NetworkType, ContractRegistry>)
      //     : ({} as Record<NetworkType, ContractRegistry>)
      //   delete all[this.network]
      //   localStorage.setItem(this.STORAGE_KEYS.ADDRESSES, JSON.stringify(all))
      // } catch (e) {
      //   console.warn("Error clearing addresses data:", e)
      // }
      this.saveMap<MyscContractData>("MYSC", {})
      this.clearContractAddressMap()
      this.artifactCache.clear()
    } catch (error) {
      console.warn("Error clearing localStorage:", error)
    }
  }
}

const DEFAULT_CONTRACTS_NAME = [
  "obsidionDeployerFPC",
  "webauthnModule",
  "devModule",
  "emailRegistry",
  "identityRegistry",
  "ETH",
  "DAI",
  "USDC",
] as const

export type ContractName = (typeof DEFAULT_CONTRACTS_NAME)[number]

const getHardcodedArtifact = async (contract: ContractName, path?: string) => {
  if (path) {
    return loadContractArtifact(await dynamicImport(path))
  }

  const dirPath = "../../contracts"
  let artifactJson = null
  if (contract === "obsidionDeployerFPC") {
    artifactJson = await dynamicImport(
      `${dirPath}/obsidion_deployer_fpc/target/obsidion_deployer_fpc-ObsidionDeployerFPC.json`,
    )
  }
  if (contract === "webauthnModule") {
    artifactJson = await dynamicImport(
      `${dirPath}/authenticators/webauthn/target/webauthn_authenticator-WebauthnModule.json`,
    )
  }
  if (contract === "devModule") {
    artifactJson = await dynamicImport(
      `${dirPath}/authenticators/dev/target/dev_authenticator-DevModule.json`,
    )
  }
  if (contract === "emailRegistry") {
    artifactJson = await dynamicImport(
      `${dirPath}/email_registry/target/email_registry-EmailRegistry.json`,
    )
  }
  if (contract === "identityRegistry") {
    artifactJson = await dynamicImport(
      `${dirPath}/identity_registry/target/identity_registry-IdentityRegistry.json`,
    )
  }
  if (contract === "USDC") {
    artifactJson = await dynamicImport(`${dirPath}/aztec_token/target/token-Token.json`)
  }
  if (contract === "ETH" || contract === "DAI") {
    const artifact = (await dynamicImport("@aztec/noir-contracts.js/Token")).TokenContractArtifact
    return artifact
  }

  return loadContractArtifact(artifactJson as NoirCompiledContract)
}

const dynamicImport = async (path: string) => {
  return await import(/* @vite-ignore */ path)
}

/**
 * Simplified service for managing contract artifacts and instances
 */
export class ContractService {
  private version: string = "0.0.1"
  private node: AztecNode
  private pxe: PXE
  private network: NetworkType
  private storage: IContractServiceStorage
  private addressRegistryURL: string
  private artifactRegistryURL: string
  private contracts: ContractName[]
  // Singleton instance
  private static instance: ContractService | null = null

  /**
   * Get the singleton instance of ContractService
   */
  public static getInstance(
    node?: AztecNode,
    pxe?: PXE,
    network?: NetworkType,
    addressRegistryURL: string = ADDRESS_REGISTRY_URL,
    artifactRegistryURL: string = ARTIFACT_REGISTRY_URL,
    contracts: ContractName[] = [...DEFAULT_CONTRACTS_NAME],
  ): ContractService {
    if (!ContractService.instance) {
      let storage: IContractServiceStorage
      if (!node || !pxe) {
        throw new Error("First call to getInstance requires node and pxe parameters")
      }

      if (typeof window !== "undefined") {
        storage = new BrowserContractServiceStorage(network)
      } else {
        storage = new NodeContractServiceStorage(network)
      }
      ContractService.instance = new ContractService(
        storage,
        node,
        pxe,
        network,
        addressRegistryURL,
        artifactRegistryURL,
        contracts,
      )
      console.log("ContractService instance created")
    }
    console.log("using existing ContractService instance")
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
  ) {
    this.storage = storage
    this.node = node
    this.pxe = pxe
    this.network = network
    this.addressRegistryURL = addressRegistryURL
    this.artifactRegistryURL = artifactRegistryURL
    this.contracts = contracts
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

  /**
   * Fetch registry data from the Obsidion registry
   */
  // public async fetchAddressesForRegistry(): Promise<ContractRegistry | null> {
  public async fetchAddressesForRegistry(): Promise<void> {
    console.log(`fetchAddressesForRegistry...`)
    // if (this.network !== "testnet") {
    //   console.log(`Not fetching registry data for ${this.network}`)
    //   return null
    // }

    try {
      // // Check if we already have cached data for this network
      // const registryData = this.storage.getAddressesFromRegistry()
      // if (registryData) {
      //   console.log(`Using cached registry data for ${this.network}`)
      //   return registryData
      // }

      const response = await fetch(this.addressRegistryURL)

      if (!response.ok) {
        throw new Error(`Failed to fetch registry: ${response.statusText}`)
      }

      const data = await response.json()
      // Return only the data for the active network
      // const networkData = data[this.network]
      // if (!networkData) {
      //   throw new Error(`No data found for network ${this.network} in registry`)
      // }
      const contractsData = data[this.version]
      if (!contractsData) {
        throw new Error(`No data found for version ${this.version} in registry`)
      }

      // // Set the contract addresses into map
      // for (const contract of this.contracts) {
      //   const rawAddress = networkData[contract]
      //   if (rawAddress && typeof rawAddress === "string") {
      //     try {
      //       const address = AztecAddress.fromString(rawAddress)
      //       this.storage.setContractAddress(contract, address)
      //     } catch (error) {
      //       console.error(`Error parsing address for ${contract}:`, error)
      //     }
      //   }
      // }

      // Set the contract addresses into map
      for (const contract of this.contracts) {
        const contractData = contractsData[contract]
        // address is a nested object in the registry
        const rawAddress = contractData.address?.[this.network]
        if (rawAddress && typeof rawAddress === "string") {
          try {
            const address = AztecAddress.fromString(rawAddress)
            this.storage.setContractAddress(contract, address)
          } catch (error) {
            console.error(`Error parsing address for ${contract}:`, error)
          }
        }
        const artifactHash = contractData.artifactHash
        if (artifactHash) {
          this.storage.setArtifactHashCache(contract, artifactHash)
        }

        // special cases
        const obsidionDeployerFPCSigningKey = contractData.signingKey?.[this.network]
        if (obsidionDeployerFPCSigningKey) {
          this.setMyscContractData("obsidionDeployerFPCSigningKey", obsidionDeployerFPCSigningKey)
        }
      }

      // return data
    } catch (error) {
      console.error("Error fetching contract registry:", error)
      throw error
    }
  }

  /**
   * Register a local contract address directly in the contract map
   * This is useful during tests when contracts are deployed on-the-fly
   * and need to be immediately available to other services
   */
  public setContractAddress(name: ContractName, address: AztecAddress): void {
    console.log(`Registering local contract "${name}" at address ${address.toString()}`)
    // Store in the contract address map
    this.storage.setContractAddress(name, address)

    // // 2) fetch (or default) the whole registry
    // const registryData = this.storage.getAddressesFromRegistry() || ({} as ContractRegistry)
    // console.log(`registryData: ${JSON.stringify(registryData)}`)

    // // 3) ensure there is _some_ object for this.network (even if it’s “empty”)
    // if (!registryData[this.network]) {
    //   // cast so TS will let us assign into it
    //   registryData[this.network] = {} as ContractRegistry[typeof this.network]
    // }

    // console.log(`registryData[this.network]: ${JSON.stringify(registryData[this.network])}`)

    // // 4) now we can assert it’s non-null and write the new field
    // registryData[this.network]![name] = address.toString()

    // console.log(
    //   `registryData[this.network][name]: ${JSON.stringify(registryData[this.network]![name])}`,
    // )
    // // 5) Persist back to storage
    // this.storage.setAddressesToRegistry(registryData)
  }

  private async loadContractsIfNeeded(): Promise<void> {
    console.log("loadContractsIfNeeded...")
    if (this.storage.getContractAddressMap().size === 0) {
      console.log(`Contract address map is empty, loading addresses first...`)
      await this.fetchAddressesForRegistry()
    }
  }

  public async getContractAddress(contract: ContractName): Promise<AztecAddress | undefined> {
    console.log("getContractAddress. contract:", contract)
    await this.loadContractsIfNeeded()

    // Try to use in-memorycached data first
    const contractAddress = this.storage.getContractAddress(contract)
    console.log(`contractAddress: ${contractAddress}`)
    if (contractAddress) {
      return contractAddress
    }

    // // Try to use registry data stored in local storage if browser
    // const registryData = this.storage.getAddressesFromRegistry()
    // const registryDataMap = registryData?.[this.network]
    // if (registryDataMap) {
    //   const rawAddress = registryDataMap[contract]
    //   if (rawAddress && typeof rawAddress === "string") {
    //     const address = AztecAddress.fromString(rawAddress)
    //     this.storage.setContractAddress(contract, address)
    //     return address
    //   }
    // }

    // // If no cache, fetch the data
    // const networkData = await this.fetchAddressesForRegistry()
    // if (networkData) {
    //   let rawAddress = networkData[contract]
    //   if (rawAddress && typeof rawAddress === "string") {
    //     const address = AztecAddress.fromString(rawAddress)
    //     this.storage.setContractAddress(contract, address)
    //     return address
    //   }
    // }

    return undefined
  }

  /**
   * Get a contract instance for a specific contract by name
   */
  public async getContract(contract: ContractName, account: AccountWallet): Promise<ContractBase> {
    try {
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
    account: AccountWallet,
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

    return this.getContractInstanceWithAddress(address)
  }

  private async getContractInstanceWithAddress(
    address: AztecAddress,
  ): Promise<ContractInstanceWithAddress> {
    const cachedInstance = this.storage.getInstanceCache().get(address)
    if (cachedInstance) {
      console.log(`Using cached instance for contract at ${address}`)
      return cachedInstance
    }

    try {
      const instance = await this.node.getContract(address)

      if (!instance) {
        throw new Error(`Could not get contract instance for contract at ${address.toString()}`)
      }

      this.storage.setInstanceCache(address, instance)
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
    console.log("getClassIdForContract. contract:", contract)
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
      const classId = instance?.originalContractClassId || undefined

      if (!classId) {
        throw new Error(`Could not get class ID for contract at ${address}`)
      }

      return classId
    } catch (error) {
      console.error(`Failed to get class ID for contract at ${address}:`, error)
      throw error
    }
  }

  // TODO: how to optionally load hardcoded artifacts?
  // also, in sandbox, you wanna load the artifact with the class id deployed on testnet.
  // how to handle this?

  public async getArtifactForContract(
    contract: ContractName,
    options?: GetArtifactOptions,
  ): Promise<ContractArtifact> {
    console.log("getting artifact for contract", contract, "on netwrok", this.network)
    // Check if already cached
    const cachedArtifactPromise = this.storage.getArtifactCache().get(contract)
    if (cachedArtifactPromise) {
      console.log(`Using cached artifact for ${contract}`)
      return await cachedArtifactPromise
    }

    const { type, hardcodeArtifactPath } = options || {}

    // if its node env, e.g. testing, we load the artifact from the local path
    if (this.storage instanceof NodeContractServiceStorage && type === "hardcoded") {
      const artifact = getHardcodedArtifact(contract, hardcodeArtifactPath)
      this.storage.setArtifactCache(contract, artifact)
      return artifact
    }

    try {
      // uglyyyy
      // let isSandbox = this.network === "sandbox"
      // let sandboxNode: AztecNode | null = null
      // if (isSandbox) {
      //   sandboxNode = this.node
      //   const node = createAztecNodeClient(TESTNET_NODE_URL)
      //   // no need to change pxe as the following flow doesn't use pxe
      //   await this.setActiveNetwork(node, this.pxe, "testnet")
      // }

      // Make sure addresses are loaded for testnet
      // await this.loadContractsIfNeeded()

      // Create a new promise for fetching the artifact
      const artifactPromise = (async () => {
        // This has to be inside this promise instead of outside e.g. below this promise
        // so that network won't change in the middle of getClassIdForContract()
        // if (isSandbox && sandboxNode) {
        //   // reset to sandbox
        //   console.log("resetting to sandbox")
        //   await this.setActiveNetwork(sandboxNode, this.pxe, "sandbox")
        // }

        try {
          // // Get the class ID and download artifact from testnet
          // const classId = await this.getClassIdForContract(contract)
          // // Get the artifact for the class ID
          // return this.getArtifactForClassId(classId)
          const artifactHash = await this.getArtifactHashForContract(contract)
          if (!artifactHash) {
            throw new Error(`No artifact hash found for contract ${contract}`)
          }
          // const response = await fetch(`${this.artifactRegistryURL}/${artifactHash}`, {
          //   method: "GET",
          //   headers: {
          //     "Content-Type": "application/json",
          //   },
          // })
          // // const data = await response.json()
          // if (!response.ok) {
          //   throw new Error(
          //     `Failed to fetch ${this.artifactRegistryURL}/${artifactHash}: ${response.status} ${
          //       response.statusText
          //     } | ${await response.text()}`,
          //   )
          // }
          // // const data = await response.json()
          // // return loadContractArtifact(data) as unknown as ContractArtifact
          // const data = await response.json()
          // return ContractArtifactSchema.parse(data)
          return await this.getArtifactByHash(artifactHash)
        } catch (error) {
          console.error(`Error getting artifact for contract ${contract}:`, error)
          throw error
        }
      })()

      this.storage.setArtifactCache(contract, artifactPromise)

      return artifactPromise
    } catch (error) {
      console.error(`Error getting artifact for contract ${contract}:`, error)
      throw error
    }
  }

  // how to optionally load hardcoded artifacts?
  public async getArtifactForClassId(classId: Fr): Promise<ContractArtifact> {
    const classIdString = classId.toString()
    console.log(
      `Downloading artifact for class ID ${classIdString} from ${this.artifactRegistryURL}/${classIdString}.json`,
    )
    try {
      const artifactHash = await this.getArtifactHashByClassId(classId)
      const response = await fetch(`${this.artifactRegistryURL}/${artifactHash}`, {
        method: "GET",
        headers: {
          "Content-Type": "application/json",
        },
      })
      if (!response.ok) {
        throw new Error(
          `Failed to fetch ${this.artifactRegistryURL}/${artifactHash}: ${response.status} ${
            response.statusText
          } | ${await response.text()}`,
        )
      }
      const data = await response.json()
      // return ContractArtifactSchema.parse(data)
      return ContractArtifactSchema.parse(JSON.parse(JSON.stringify(data)))
    } catch (error) {
      console.error(`Error getting artifact for class ID ${classId}:`, error)
      throw error
    }
  }

  public async getArtifactHashForContract(contract: ContractName): Promise<string | undefined> {
    if (this.storage.getArtifactHashCache().size === 0) {
      await this.fetchAddressesForRegistry()
    }

    const cachedArtifactHash = this.storage.getArtifactHashCache().get(contract)
    if (cachedArtifactHash) {
      console.log(`Using cached artifact hash for ${contract}`)
      return cachedArtifactHash
    }
    return undefined
  }

  // patch: to use old artifact registry and fetch artifact by artifact hash instead of class id.
  private async getArtifactHashByClassId(classId: Fr): Promise<string> {
    try {
      // TODO: artifact hash should be cached too. so that we don't have to fetch it from the node every time.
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

  private async getArtifactByHash(artifactHash: string): Promise<ContractArtifact> {
    console.log(
      `Getting artifact by hash ${artifactHash} from ${this.artifactRegistryURL}/${artifactHash}`,
    )
    const response = await fetch(`${this.artifactRegistryURL}/${artifactHash}`, {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
      },
    })
    const data = await response.json()
    // return loadContractArtifact(data) as unknown as ContractArtifact
    return ContractArtifactSchema.parse(JSON.parse(JSON.stringify(data)))
  }

  /**
   * Register all contracts for the current network
   */
  public async registerAllContracts(): Promise<void> {
    // Make sure addresses are loaded
    await this.loadContractsIfNeeded()

    for (const contract of this.contracts) {
      console.log(`contract: ${contract}`)
      const cachedAddress = this.storage.getContractAddress(contract)
      console.log(`cachedAddress: ${cachedAddress}`)
      if (cachedAddress) {
        try {
          console.log(`Using cached address for ${contract}`)
          await this.registerContractWithName(contract)
          console.log(`Successfully registered ${contract}`)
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
    try {
      // Get contract address
      const contractAddress = await this.getContractAddress(contract)
      if (!contractAddress) {
        console.warn(`No address found for contract ${contract}, skipping registration`)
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
      const obsidionDeployerFPCAddress = this.storage.getContractAddress("obsidionDeployerFPC")
      console.log(`Registering contract at address ${contractAddress.toString()}`)

      // Check if already registered
      let contractInstance: ContractInstanceWithAddress | null = null
      const metadata = await this.pxe.getContractMetadata(contractAddress)
      if (metadata && metadata.contractInstance) {
        if (obsidionDeployerFPCAddress && obsidionDeployerFPCAddress.equals(contractAddress)) {
          // Special case for obsidionDeployerFPC - perform accountManager.register()
          await this.registerObsidionDeployerAccount(contractAddress, metadata.contractInstance)
        }
        return
      } else {
        contractInstance = await this.getContractInstanceWithAddress(contractAddress)
      }

      if (!contractInstance) {
        throw new Error(`Contract instance not found for contract at ${contractAddress.toString()}`)
      }
      // Get the artifact for this address
      let artifact: ContractArtifact
      if (contractName) {
        artifact = await this.getArtifactForContract(contractName)
      } else {
        assert(
          this.network == "testnet",
          `Fetching artifact for class id only for contracts on ${this.network}`,
        )
        const contractClass = await this.node.getContractClass(
          contractInstance.currentContractClassId,
        )
        if (!contractClass || !contractClass.artifactHash) {
          throw new Error(
            `No artifact hash found for contract instance ${contractInstance.currentContractClassId}`,
          )
        }
        artifact = await this.getArtifactByHash(contractClass.artifactHash.toString())
      }

      if (obsidionDeployerFPCAddress && obsidionDeployerFPCAddress.equals(contractAddress)) {
        await this.registerObsidionDeployerAccount(contractAddress, contractInstance)
      }

      // patch for class id mismatch
      contractInstance.currentContractClassId = contractInstance.originalContractClassId

      // Register the contract with PXE
      await this.pxe.registerContract({
        instance: contractInstance,
        artifact: artifact,
      })

      console.log(`Successfully registered contract at ${contractAddress.toString()}`)
    } catch (error) {
      console.error(`Error registering contract at ${contractAddress.toString()}:`, error)
      throw error
    }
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
      if (registeredAccounts.some((acc) => acc.address.equals(address))) {
        console.log(`Obsidion deployer account is already registered`)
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
  public async registerUserAccount(
    address: AztecAddress,
    secretKey: string,
    artifact: ContractArtifact,
  ): Promise<void> {
    try {
      // Get the contract instance
      const instance = await this.getContractInstanceWithAddress(address)

      // Register the contract
      await this.pxe.registerContract({
        instance: instance,
        artifact: artifact,
      })

      // Register the account with the private key
      const partialAddress = await computePartialAddress(instance)
      await this.pxe.registerAccount(Fr.fromString(secretKey), partialAddress)

      console.log(`Successfully registered user account at ${address.toString()}`)
    } catch (error) {
      console.error(`Error registering user account:`, error)
      throw error
    }
  }

  public getMyscContractData(key: string): string | boolean | null {
    const data = this.storage.getMyscContractData()

    if (key === "obsidionDeployerFPCSigningKey" && data) {
      return data.obsidionDeployerFPCSigningKey
    } else if (key === "burnerContract" && data) {
      return data.burnerContract
    }

    return null
  }

  public setMyscContractData(key: string, data: string | boolean): void {
    let myscContractData = this.storage.getMyscContractData()

    if (!myscContractData) {
      myscContractData = {
        obsidionDeployerFPCSigningKey: "",
        burnerContract: false,
      }
    }

    if (key === "obsidionDeployerFPCSigningKey" && myscContractData) {
      myscContractData.obsidionDeployerFPCSigningKey = data as string
    } else if (key === "burnerContract" && myscContractData) {
      myscContractData.burnerContract = data as boolean
    }

    if (myscContractData) {
      this.storage.setMyscContractData(myscContractData)
    }
  }

  public clearCache() {
    this.storage.clear()
  }

  public clearArtifactCache() {
    this.storage.getArtifactCache().clear()
  }

  public clearContractAddressMap() {
    this.storage.clearContractAddressMap()
  }

  public clearInstanceCache() {
    this.storage.getInstanceCache().clear()
  }
}
