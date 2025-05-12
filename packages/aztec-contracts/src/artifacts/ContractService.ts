//purpose of this class is to get all of the artifacts when they are needed within the app.

import { AccountManager, AztecNode, Fq, Fr, GrumpkinScalar, PXE, type NoirCompiledContract } from "@aztec/aztec.js"
import { ContractArtifact, loadContractArtifact } from "@aztec/stdlib/abi"
import { computePartialAddress, ContractInstanceWithAddress, getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { AztecAddress, ContractBase, AccountWallet, Contract } from "@aztec/aztec.js"
import { OBSIDION_DEPLOYER_SECRET_KEY } from "../fee/feeJuiceDeployer.js"
import { ObsidionDeployerFPCContractClass } from "../fee/ObsidionDeployerFPCContract.js"


//interface for the contract service
interface JsonRpcResponse {
  jsonrpc: string
  id: number
  result?: {
    originalContractClassId: string
    [key: string]: any
  }
  error?: {
    message: string
    [key: string]: any
  }
}

// Registry response interface
interface ContractRegistry {
  [network: string]: {
    obsidionDeployerFPC: string
    obsidionDeployerFPCSigningKey: string
    webauthnModule: string
    devModule: string
    tokens: {
      ETH: string
      DAI: string
      USDC: string
      [token: string]: string
    }
    fpcAddress: string
    emailRegistry: string
    identityRegistry: string
    burnerContract: boolean
    [key: string]: any
  }
}

type NetworkType = "testnet" | "obsidion_devnet" | "sandbox"

const NODE_URL = "https://aztec-alpha-testnet-fullnode.zkv.xyz"
const SANDBOX_NODE_URL = "http://localhost:8080"
const REGISTRY_URL = "https://registry.obsidion.xyz/addresses"
const ARTIFACTS_URL = "https://artifacts.obsidion.xyz/contracts"

/**
 * Simplified service for managing contract artifacts and instances
 */
export class ContractService {
  private artifactCache: Map<string, ContractArtifact> = new Map()
  private contractAddressMap: Map<string, AztecAddress> = new Map()
  private registryData: ContractRegistry | null = null
  private node: AztecNode
  private pxe: PXE
  private network: NetworkType
  private nodeUrl: string
  private readonly LOCAL_STORAGE_KEY = "obsidion_addresses"
  
  // Singleton instance
  private static instance: ContractService | null = null

  /**
   * Get the singleton instance of ContractService
   */
  public static getInstance(node?: AztecNode, pxe?: PXE, network?: NetworkType): ContractService {
    if (!ContractService.instance) {
      if (!node || !pxe) {
        throw new Error("First call to getInstance requires node and pxe parameters")
      }
      ContractService.instance = new ContractService(node, pxe, network)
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

  private constructor(node: AztecNode, pxe: PXE, network: NetworkType = 'testnet') {
    this.node = node
    this.pxe = pxe
    this.network = network
    
    // Set node URL based on network
    this.nodeUrl = network === 'sandbox' ? SANDBOX_NODE_URL : NODE_URL
    
    console.log(`ContractService initialized with network: ${network}, node URL: ${this.nodeUrl}`)
    
    // Update the node if needed
    this.updateNodeUrlIfNeeded()
  }

  /**
   * Helper method to update the node instance with the correct URL
   */
  private async updateNodeUrlIfNeeded(): Promise<void> {
    const expectedUrl = this.network === 'sandbox' ? SANDBOX_NODE_URL : NODE_URL
    
    // If node URL doesn't match expected URL, create a new node instance
    if (this.nodeUrl !== expectedUrl) {
      console.log(`Creating new AztecNode with URL: ${expectedUrl}`)
      try {
        // Import dynamically to avoid circular dependencies
        const { createAztecNodeClient } = await import('@aztec/aztec.js')
        this.node = await createAztecNodeClient(expectedUrl)
        this.nodeUrl = expectedUrl
        console.log(`Successfully created new AztecNode with URL: ${expectedUrl}`)
      } catch (error) {
        console.error(`Failed to create new AztecNode with URL ${expectedUrl}:`, error)
      }
    }
  }

  /**
   * Set the active network
   */
  public async setActiveNetwork(network: NetworkType): Promise<void> {
    this.network = network
    this.nodeUrl = network === 'sandbox' ? SANDBOX_NODE_URL : NODE_URL
    
    // Update the node with the correct URL
    await this.updateNodeUrlIfNeeded()
    
    this.contractAddressMap.clear()
  }

  /**
   * Get the currently active network
   */
  public getActiveNetwork(): NetworkType {
    return this.network
  }

  public getNodeUrl(): string {
    return this.nodeUrl
  }

  /**
   * Fetch registry data from the Obsidion registry
   */
  public async fetchRegistry(): Promise<ContractRegistry> {
    try {
      console.log(`Fetching registry data from ${REGISTRY_URL}`)
      const response = await fetch(REGISTRY_URL)
      
      if (!response.ok) {
        throw new Error(`Failed to fetch registry: ${response.statusText}`)
      }
      
      const data = await response.json() as ContractRegistry
      this.registryData = data
      return data
    } catch (error) {
      console.error("Error fetching contract registry:", error)
      throw error
    }
  }

  /**
   * Load contract addresses from registry or localStorage
   */
  public async loadContractAddresses(): Promise<void> {
    try {
      // For sandbox, try to load from localStorage
      if (this.network === 'sandbox') {
        const localAddresses = this.getLocalAddresses()
        if (localAddresses && Object.keys(localAddresses).length > 0) {
          await this.processAddressData(localAddresses)
          console.log("Using addresses from localStorage")
          return
        }
      }
      
      // Fetch from registry
      console.log(`Fetching registry data from ${REGISTRY_URL}`)
      const response = await fetch(REGISTRY_URL)
      
      if (!response.ok) {
        throw new Error(`Failed to fetch registry: ${response.statusText}`)
      }
      
      const data = await response.json() as ContractRegistry
      
      if (data[this.network]) {
        await this.processAddressData(data[this.network])
        console.log(`Loaded addresses from registry for ${this.network}`)
      } else {
        console.error(`No data found for network ${this.network} in registry`)
      }
    } catch (error) {
      console.error('Error loading contract addresses:', error)
      throw error
    }
  }

  /**
   * Process address data into the address map
   */
  private async processAddressData(data: any): Promise<void> {
    // Clear existing addresses
    this.contractAddressMap.clear()
    
    // Add non-token addresses
    for (const [key, value] of Object.entries(data)) {
      if (key !== 'tokens' && typeof value === 'string') {
        this.contractAddressMap.set(key, AztecAddress.fromString(value))
      }
    }
    
    // Add token addresses
    if (data.tokens && typeof data.tokens === 'object') {
      for (const [symbol, address] of Object.entries(data.tokens)) {
        if (typeof address === 'string') {
          this.contractAddressMap.set(symbol, AztecAddress.fromString(address))
        }
      }
    }
  }

  /**
   * Get addresses from localStorage for sandbox environment
   */
  private getLocalAddresses(): Record<string, any> | null {
    try {
      const storedData = localStorage.getItem(this.LOCAL_STORAGE_KEY)
      if (!storedData) return null
      
      const parsedData = JSON.parse(storedData)
      return parsedData[this.network] || null
    } catch (error) {
      console.warn('Error reading from localStorage:', error)
      return null
    }
  }

  /**
   * Store contract addresses
   */
  public async saveContractAddresses(
    addressData: Record<string, any>, 
    persist: boolean = false
  ): Promise<void> {
    try {
      await this.processAddressData(addressData)
      
      // Optionally persist to localStorage (only for sandbox)
      if (persist && this.network === 'sandbox') {
        let storedData = localStorage.getItem(this.LOCAL_STORAGE_KEY)
        let parsedData = storedData ? JSON.parse(storedData) : {}
        
        parsedData[this.network] = {
          ...(parsedData[this.network] || {}),
          ...addressData
        }
        
        localStorage.setItem(this.LOCAL_STORAGE_KEY, JSON.stringify(parsedData))
      }
    } catch (error: any) {
      console.error('Error saving contract addresses:', error)
      throw error
    }
  }

  /**
   * Get a contract address by name
   */
  public async getContractAddress(contract: string): Promise<AztecAddress> {
    // Make sure addresses are loaded
    if (this.contractAddressMap.size === 0) {
      await this.loadContractAddresses()
    }

    // Handle token contracts
    if (contract.startsWith("token:")) {
      const tokenSymbol = contract.split(":")[1]
      if (!tokenSymbol) {
        throw new Error(`Token symbol not found for contract ${contract}`)
      }
      const address = this.contractAddressMap.get(tokenSymbol)
      if (address) {
        return address
      }
      throw new Error(`Token ${tokenSymbol} not found for network ${this.network}`)
    }

    // Handle other contracts
    const address = this.contractAddressMap.get(contract)
    if (address) {
      return address
    }

    throw new Error(`Contract ${contract} not found for network ${this.network}`)
  }

  /**
   * Get a contract instance
   */
  public async getArtifact(contract: string): Promise<ContractArtifact> {
    // Check cache first
    const cachedArtifact = this.artifactCache.get(contract)
    if (cachedArtifact) {
      console.log(`Returning cached artifact for ${contract}`)
      return cachedArtifact
    }
    
    try {
      // Get the address for this contract
      const address = await this.getContractAddress(contract)
      
      // Download the artifact for this address
      const noirArtifact = await this.downloadArtifactForAddress(address.toString())
      
      // Convert and cache
      const contractArtifact = loadContractArtifact(noirArtifact)
      this.artifactCache.set(contract, contractArtifact)
      
      return contractArtifact
    } catch (error) {
      console.error(`Error fetching artifact for contract ${contract}:`, error)
      throw error
    }
  }

  /**
   * Download the artifact for a specific address
   */
  private async downloadArtifactForAddress(address: string): Promise<NoirCompiledContract> {
    try {
      console.log(`Getting class ID for contract at ${address}`)
      // First get the class ID for the contract address
      const classId = await this.getClassIdForContractAddress(address)
      
      console.log(`Downloading artifact for class ID ${classId} from ${ARTIFACTS_URL}/${classId}.json`)
      const response = await fetch(`${ARTIFACTS_URL}/${classId}.json`)
      
      if (!response.ok) {
        throw new Error(`Failed to fetch artifact for class ID ${classId}: ${response.statusText}`)
      }
      
      const data = await response.json() as NoirCompiledContract  
      console.log(`Successfully downloaded artifact for class ID ${classId}`)

      // Convert to NoirCompiledContract
      const noirArtifact = loadContractArtifact(data) as unknown as NoirCompiledContract
      return noirArtifact
    } catch (error) {
      console.error(`Error downloading artifact for address ${address}:`, error)
      throw error
    }
  }

  /**
   * Get the class ID for a contract address
   */
  private async getClassIdForContractAddress(address: string): Promise<string> {
    try {
      console.log(`Fetching class ID for contract at ${address} from node ${this.nodeUrl}`)
      const response = await fetch(this.nodeUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: Math.floor(Math.random() * 10 ** 10),
          method: "node_getContract",
          params: [address],
        }),
      })
      
      const data = await response.json()
      if (data.error) {
        throw new Error(`Failed to get contract: ${data.error.message}`)
      }
      if (!data.result) {
        throw new Error("No result returned from the API")
      }
      
      const classId = data.result.originalContractClassId
      console.log(`Found class ID for contract at ${address}: ${classId}`)
      return classId
    } catch (error) {
      console.error(`Failed to get class ID for contract at ${address}:`, error)
      throw error
    }
  }

  /**
   * Get a contract instance for a specific contract by name
   */
  public async getContract(contract: string, account: AccountWallet): Promise<ContractBase> {
    try {
      // Get the contract address
      const contractAddress = await this.getContractAddress(contract)
      
      // Get the artifact
      const artifact = await this.getArtifact(contract)
      
      // Create the contract instance
      return await Contract.at(contractAddress, artifact, account) as unknown as ContractBase
    } catch (error) {
      console.error(`Error getting contract ${contract}:`, error)
      throw error
    }
  }

  /**
   * Register the obsidion deployer account for testnet
   */
  private async registerObsidionDeployer(): Promise<boolean> {
    try {
      console.log('Registering obsidion deployer')
      
      // Get the address for obsidionDeployerFPC
      const address = await this.getContractAddress('obsidionDeployerFPC')
      console.log(`Found obsidionDeployerFPC at ${address.toString()}`)
      
      // Get the contract instance
      let instance = await this.node.getContract(address)
      if (!instance) {
        console.error(`Contract instance not found for obsidionDeployerFPC at ${address.toString()}`)
        return false
      }

      const artifact = await this.getArtifact('obsidionDeployerFPC')
      await this.pxe.registerContract({
        instance: instance,
        artifact: artifact
      })

      console.log(`Successfully registered obsidion deployer account`)
      await this.pxe.registerAccount(
        Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
        await computePartialAddress(instance)
      )
      
      return true
    } catch (error: any) {
      console.error(`Error registering obsidion deployer account:`, error)
      throw error
    }
  }

  /**
   * Register a contract with PXE
   */
  public async registerContract(contract: string): Promise<AztecAddress> {
    try {
      // Get contract address
      const contractAddress = await this.getContractAddress(contract)
      console.log(`Registering contract ${contract} at address ${contractAddress.toString()}`)
      
      // Check if already registered
      try {
        const metadata = await this.pxe.getContractMetadata(contractAddress)
        if (metadata && metadata.contractInstance) {
          console.log(`Contract ${contract} is already registered`)
          
          // Special case for obsidionDeployerFPC
          if (contract === "obsidionDeployerFPC") {
            await this.registerObsidionDeployerAccount(contractAddress)
          }
          
          return contractAddress
        }
      } catch (e) {
        // Contract not registered yet, continue
      }
      
      // Get contract instance
      const contractInstance = await this.node.getContract(contractAddress)
      if (!contractInstance) {
        throw new Error(`Contract instance not found for ${contract}`)
      }
      
      // Special handling for testnet
      if (this.network === 'testnet') {
        // For obsidionDeployerFPC, just register the account
        if (contract === "obsidionDeployerFPC") {
          await this.registerObsidionDeployerAccount(contractAddress, contractInstance)
          return contractAddress
        }
        
        // For other contracts on testnet, try to get artifact but don't fail if we can't
        try {
          const artifact = await this.getArtifact(contract)
          await this.pxe.registerContract({
            instance: contractInstance,
            artifact: artifact
          })
        } catch (error) {
          console.warn(`Error registering contract ${contract} on testnet:`, error)
          // Continue despite the error for testnet
        }
      } else {
        // For sandbox, require the artifact
        const artifact = await this.getArtifact(contract)
        await this.pxe.registerContract({
          instance: contractInstance,
          artifact: artifact
        })
        
        // For obsidionDeployerFPC, also register the account
        if (contract === "obsidionDeployerFPC") {
          await this.registerObsidionDeployerAccount(contractAddress, contractInstance)
        }
      }
      
      return contractAddress
    } catch (error) {
      console.error(`Error registering contract ${contract}:`, error)
      throw error
    }
  }

  /**
   * Helper to register the obsidion deployer account
   */
  private async registerObsidionDeployerAccount(
    address: AztecAddress, 
    instance?: ContractInstanceWithAddress
  ): Promise<void> {
    try {
      // Get instance if not provided
      if (!instance) {
        const contractInstance = await this.node.getContract(address)
        if (!contractInstance) {
          throw new Error(`Contract instance not found for ${address.toString()}`)
        }
        instance = contractInstance
      }
      
      const obsidionDeployerFPCWallet = await (
      await AccountManager.create(
        this.pxe,
        Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
        new ObsidionDeployerFPCContractClass(
          GrumpkinScalar.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
          this.node,
        ),
        instance.salt,
        )
      ).getWallet()

      if (instance) {
        await this.pxe.registerAccount(
          Fr.fromString(OBSIDION_DEPLOYER_SECRET_KEY),
          await computePartialAddress(instance)
        )

        await this.pxe.registerContract({
          instance: instance,
          artifact: await this.getArtifact("obsidionDeployerFPC")
        })

        console.log(`Successfully registered obsidion deployer account`)
      }
    } catch (error) {
      console.error(`Error registering obsidion deployer account:`, error)
    }
  }

  /**
   * Register all contracts for the current network
   */
  public async registerContracts(): Promise<void> {
    console.log(`Starting contract registration for ${this.network} using node URL: ${this.nodeUrl}`)
    
    // Make sure we have the right node URL set
    await this.updateNodeUrlIfNeeded()
    
    // Make sure addresses are loaded
    if (this.contractAddressMap.size === 0) {
      await this.loadContractAddresses()
    }
    
    // Register main contracts first
    const mainContracts = [
      'obsidionDeployerFPC',
      'webauthnModule',
      'devModule',
      'emailRegistry',
      'identityRegistry'
    ]
    
    for (const contract of mainContracts) {
      if (this.contractAddressMap.has(contract)) {
        try {
          await this.registerContract(contract)
          console.log(`Successfully registered ${contract}`)
        } catch (error) {
          console.error(`Error registering ${contract}:`, error)
        }
      }
    }
    
    // Register tokens
    const tokenSymbols = ['ETH', 'DAI', 'USDC']
    for (const symbol of tokenSymbols) {
      if (this.contractAddressMap.has(symbol)) {
        try {
          // For tokens, we need to get the address and register directly
          const tokenAddress = this.contractAddressMap.get(symbol)!
          
          // Get contract instance
          const tokenInstance = await this.node.getContract(tokenAddress)
          if (!tokenInstance) {
            console.warn(`Token instance not found for ${symbol}`)
            continue
          }
          
          // Try to get artifact and register
          try {
            const noirArtifact = await this.downloadArtifactForAddress(tokenAddress.toString())
            const tokenArtifact = loadContractArtifact(noirArtifact)
            
            await this.pxe.registerContract({
              instance: tokenInstance,
              artifact: tokenArtifact
            })
            
            console.log(`Successfully registered token ${symbol}`)
          } catch (error) {
            console.error(`Error registering token ${symbol}:`, error)
            
            // For testnet, continue despite errors
            if (this.network === 'testnet') {
              console.log(`Skipping artifact registration for token ${symbol} on testnet`)
            }
          }
        } catch (error) {
          console.error(`Error processing token ${symbol}:`, error)
        }
      }
    }
    
    console.log(`Completed contract registration for ${this.network}`)
  }

  /**
   * Register a user account contract
   */
  public async registerUserAccount(
    address: AztecAddress, 
    secretKey: string, 
    artifact: ContractArtifact
  ): Promise<void> {
    try {
      // Get the contract instance
      const instance = await this.node.getContract(address)
      if (!instance) {
        throw new Error(`Account contract not found at ${address.toString()}`)
      }
      
      // Register the contract
      await this.pxe.registerContract({
        instance: instance,
        artifact: artifact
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

  /**
   * Import contract addresses from localStorage
   * Used primarily for sandbox environment
   */
  public async importLocalContractAddresses(persist: boolean = false): Promise<boolean> {
    try {
      // Check if we have addresses in localStorage
      const localAddresses = this.getLocalAddresses()
      if (localAddresses && Object.keys(localAddresses).length > 0) {
        // Process the addresses
        await this.processAddressData(localAddresses)
        console.log(`Imported ${Object.keys(localAddresses).length} contract addresses from localStorage`)
        return true
      }
      console.log("No addresses found in localStorage to import")
      return false
    } catch (error) {
      console.error("Error importing contract addresses from localStorage:", error)
      return false
    }
  }
}



