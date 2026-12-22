import { resolveInstanceArtifact } from "./classArtifactCatalog.js"

import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { AztecNode } from "@aztec-labs/aztec.js/node"
import { ContractBase, Contract } from "@aztec-labs/aztec.js/contracts"
import { BaseWallet } from "@aztec-labs/wallet-sdk/base-wallet"
import {
  CompleteAddress,
  computePartialAddress,
  getContractClassFromArtifact,
  ContractInstanceWithAddress,
  ContractInstancePreimageWithAddress,
} from "@aztec-labs/stdlib/contract"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { DEFAULT_CONTRACTS, Network } from "@obsidion/core/constants"
import type {
  ContractServiceConfig,
  ContractServiceOptions,
  ContractName,
  IContractServiceStorage,
  ILocalLedgerStorage,
  FetchFunction,
  OxideEnvProfile,
  OxideEnvTuple,
} from "@obsidion/core/types"
import { pinnedEntryPolicy, requireNonZeroL1Address } from "@obsidion/core/oxide"
import { getHardcodedArtifact, registerContractInPXE } from "./utils.js"
import { OxideEnvRegistryClient } from "./OxideEnvRegistryClient.js"
import type { PXE } from "@aztec-labs/pxe/client/lazy"

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") Object.values(value).forEach(deepFreeze)
  return Object.freeze(value)
}

function cloneMeta(contract: string, meta: Record<string, unknown>): Record<string, unknown> {
  try {
    return deepFreeze(JSON.parse(JSON.stringify(meta)) as Record<string, unknown>)
  } catch (error) {
    throw new Error(
      `Config snapshot: ${contract}.meta must be JSON data (${(error as Error).message})`,
    )
  }
}

export class OxideTupleUnresolvedError extends Error {}

export interface ContractChain {
  node: AztecNode
  pxe?: PXE
}

const classIds = new WeakMap<ContractArtifact, Promise<string>>()
function classIdOf(artifact: ContractArtifact): Promise<string> {
  let id = classIds.get(artifact)
  if (!id) {
    id = getContractClassFromArtifact(artifact).then((contractClass) => contractClass.id.toString())
    classIds.set(artifact, id)
    id.catch(() => classIds.delete(artifact))
  }
  return id
}

export class ContractService {
  private artifactOverrides = new Map<ContractName, ContractArtifact>()
  private knownClassIds = new Map<ContractName, Promise<string[]>>()
  private node: AztecNode
  private pxe: PXE
  private network: Network
  private storage: IContractServiceStorage
  private options: ContractServiceOptions
  private fetch: FetchFunction
  private readonly source: "profile" | "local-ledger"
  private config: ContractServiceConfig | null = null
  private readonly configAddresses: ReadonlyMap<ContractName, AztecAddress> = new Map()
  private oxideProfile: OxideEnvProfile | null = null
  private oxideClient: OxideEnvRegistryClient | null = null
  private readonly nameRegistrations = new Map<ContractName, Promise<void>>()
  private readonly accountRegistrations = new WeakMap<PXE, Map<string, Promise<void>>>()

  public constructor(
    storage: IContractServiceStorage | undefined,
    node: AztecNode | undefined,
    pxe: PXE | undefined,
    network: Network = Network.TESTNET,
    options?: ContractServiceOptions,
  ) {
    this.storage = storage!
    this.node = node!
    this.pxe = pxe!
    this.network = network
    if (options?.source !== "profile" && options?.source !== "local-ledger") {
      throw new Error(
        'ContractServiceOptions.source is required: "profile" (a config snapshot supplies ' +
          'addresses) or "local-ledger" (the caller writes them into storage).',
      )
    }
    this.options = options
    this.fetch = this.options.fetchFunction || globalThis.fetch?.bind(globalThis) || fetch
    this.source = this.options.source

    if (this.source === "profile") {
      const config = this.options.config
      if (!config) {
        throw new Error('source: "profile" requires a config snapshot')
      }
      this.requireMatchingNetwork(config)
      this.config = ContractService.snapshotOf(config)
      this.configAddresses = ContractService.addressesOf(this.config)
    }

    this.oxideProfile = this.oxideOverride(this.config) ?? null
  }

  private oxideOverride(config: ContractServiceConfig | null): OxideEnvProfile | null | undefined {
    if (this.options.oxideEnvProfile !== undefined) return this.options.oxideEnvProfile
    return config ? config.oxide : undefined
  }

  private requireMatchingNetwork(config: ContractServiceConfig): void {
    if (config.network !== this.network) {
      throw new Error(
        `Config snapshot is for network "${config.network}" but this ContractService is on ` +
          `"${this.network}"`,
      )
    }
  }

  private static snapshotOf(config: ContractServiceConfig): ContractServiceConfig {
    const contracts: ContractServiceConfig["contracts"] = {}
    for (const [name, entry] of Object.entries(config.contracts)) {
      if (!entry) continue
      contracts[name as ContractName] = {
        ...entry,
        ...(entry.meta === undefined ? {} : { meta: cloneMeta(name, entry.meta) }),
      }
    }
    return { ...config, contracts, oxide: config.oxide && { ...config.oxide } }
  }

  private static addressesOf(
    config: ContractServiceConfig,
  ): ReadonlyMap<ContractName, AztecAddress> {
    const addresses = new Map<ContractName, AztecAddress>()
    for (const [name, entry] of Object.entries(config.contracts)) {
      if (entry?.address) {
        addresses.set(name as ContractName, AztecAddress.fromStringUnsafe(entry.address))
      }
    }
    return addresses
  }

  private async configAddressMap(): Promise<ReadonlyMap<ContractName, AztecAddress>> {
    const addresses = this.configAddresses
    const tuple = await this.oxideTuple()
    if (!tuple) return addresses
    const overlaid = new Map(addresses)
    overlaid.set(DEFAULT_CONTRACTS.oxideToken, AztecAddress.fromStringUnsafe(tuple.l2Token))
    return overlaid
  }

  public async getContractRecord(contract: ContractName): Promise<{
    address: AztecAddress | undefined
    meta: Record<string, unknown> | undefined
  }> {
    const meta = await this.getRegistryContractMetadata(contract)
    const address = await this.getContractAddress(contract)
    return { address, meta }
  }

  private localLedger(): ILocalLedgerStorage {
    if (this.source !== "local-ledger") {
      throw new Error("Contract addresses come from the config snapshot in profile mode")
    }
    return this.storage as ILocalLedgerStorage
  }

  private requireMutableAddresses(operation: string): void {
    if (this.config) {
      throw new Error(
        `${operation} is unavailable in profile mode — addresses come from the config ` +
          "snapshot, which is fixed at construction.",
      )
    }
  }

  private getOxideClient(): OxideEnvRegistryClient | null {
    if (!this.oxideProfile) return null
    if (!this.oxideClient) {
      this.oxideClient = new OxideEnvRegistryClient({
        profile: this.oxideProfile,
        fetchFunction: this.fetch,
        extractOptions: pinnedEntryPolicy({
          network: this.network,
          expectedGitSha: this.oxideProfile.expectedGitSha,
        }),
      })
    }
    return this.oxideClient
  }

  public async oxideTuple(): Promise<OxideEnvTuple | null> {
    if (this.options.oxideTuple) return this.options.oxideTuple()
    if (!this.oxideProfile) return null
    const client = this.getOxideClient()!
    await client.initialize()
    return client.getCurrentTuple()
  }

  private async oxideOverlayAddress(contract: ContractName): Promise<AztecAddress | undefined> {
    if (contract !== DEFAULT_CONTRACTS.oxideToken) {
      return undefined
    }
    const tuple = await this.oxideTuple()
    return tuple ? AztecAddress.fromStringUnsafe(tuple.l2Token) : undefined
  }

  public getNetwork(): Network {
    return this.network
  }

  public getConfigVersion(): string | undefined {
    return this.config?.configVersion
  }

  public async getL1Addresses(): Promise<{
    token: string
    portal: string
  }> {
    if (!this.config) {
      throw new Error(
        `No L1 addresses found for network "${this.network}" — a local ledger states none`,
      )
    }
    const tuple = await this.oxideTuple()

    if (!tuple) {
      if (this.network === Network.MAINNET) {
        requireNonZeroL1Address("", "mainnet L1 token/portal")
      }
      return { token: "", portal: "" }
    }

    return { token: tuple.token, portal: tuple.portal }
  }

  private async getRegistryContractMetadata(
    contract: ContractName,
  ): Promise<Record<string, unknown> | undefined> {
    return this.config?.contracts[contract]?.meta
  }

  public getConfiguredClassId(contract: ContractName): string | undefined {
    if (!this.config) return undefined
    const classId = this.config.contracts[contract]?.classId
    if (!classId) {
      throw new Error(
        `The config profile for network "${this.config.network}" states no class id for ` +
          `"${contract}" — the deployment it describes does not carry that contract.`,
      )
    }
    return classId
  }

  public async setContractAddress(name: ContractName, address: AztecAddress): Promise<void> {
    this.requireMutableAddresses("setContractAddress")
    await this.localLedger().setContractAddress(name, address)
  }

  public async getContractAddress(contract: ContractName): Promise<AztecAddress | undefined> {
    if (this.config) {
      const address = (await this.configAddressMap()).get(contract)
      if (
        address === undefined &&
        contract === DEFAULT_CONTRACTS.oxideToken &&
        this.network === Network.MAINNET
      ) {
        throw new OxideTupleUnresolvedError(
          "mainnet oxideToken is unresolved: no oxide tuple (manifest unreachable or " +
            "incompatible, or no pointer configured)",
        )
      }
      return address
    }

    const overlay = await this.oxideOverlayAddress(contract)
    if (overlay) {
      return overlay
    }

    return (await this.localLedger().getContractAddress(contract)) ?? undefined
  }

  public async getContract(contract: ContractName, account: BaseWallet): Promise<ContractBase> {
    try {
      const contractAddress = await this.getContractAddress(contract)

      if (!contractAddress) {
        throw new Error(`No address found for contract ${contract}`)
      }

      const artifact = await this.getArtifactForContract(contract, contractAddress)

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

  private async getContractInstanceWithAddress(
    address: AztecAddress,
  ): Promise<ContractInstanceWithAddress> {
    try {
      const pxeInstance = await this.getContractInstanceFromPXE(address)
      if (pxeInstance) {
        return { ...pxeInstance, currentContractClassId: pxeInstance.originalContractClassId }
      }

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
    pxe: PXE = this.pxe,
  ): Promise<ContractInstancePreimageWithAddress | undefined> {
    try {
      const contractInstance = await pxe.getContractInstance(address)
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
    node: AztecNode = this.node,
  ): Promise<ContractInstanceWithAddress | undefined> {
    try {
      const contractInstance = await node.getContract(address)
      if (contractInstance) {
        return contractInstance
      }
    } catch (error) {
      console.error(`Error getting contract instance for contract ${address.toString()}:`, error)
      throw error
    }
    return undefined
  }

  private async instanceClassId(
    address: AztecAddress,
    chain: ContractChain,
  ): Promise<string | undefined> {
    const published = await this.getContractInstanceFromNode(address, chain.node)
    if (published) return published.currentContractClassId.toString()
    if (!chain.pxe) return undefined
    const local = await this.getContractInstanceFromPXE(address, chain.pxe)
    return local?.originalContractClassId.toString()
  }

  private async tryGetArtifactFromPXE(
    address: AztecAddress,
    pxe: PXE | undefined = this.pxe,
  ): Promise<ContractArtifact | undefined> {
    if (!pxe) return undefined
    const contractInstance = await this.getContractInstanceFromPXE(address, pxe)
    if (!contractInstance) return undefined
    return pxe.getContractArtifact(contractInstance.originalContractClassId)
  }

  private async fetchArtifact(options: {
    contractName?: ContractName
    address?: AztecAddress
    chain?: ContractChain
  }): Promise<ContractArtifact> {
    const { contractName, address } = options
    const chain = options.chain ?? { node: this.node, pxe: this.pxe }

    let resolvedName = contractName
    if (!resolvedName && address) {
      const contractAddressMap = this.config
        ? await this.configAddressMap()
        : await this.localLedger().getContractAddressMap()
      for (const [name, addr] of contractAddressMap.entries()) {
        if (addr.equals(address)) {
          resolvedName = name
          break
        }
      }
    }

    if (resolvedName) {
      const override = this.artifactOverrides.get(resolvedName)
      if (override) return override
    }

    if (address && !this.options.resolveClassArtifact) {
      const pxeArtifact = await this.tryGetArtifactFromPXE(address, chain.pxe)
      if (pxeArtifact) return pxeArtifact
    }

    if (this.options.resolveClassArtifact) {
      const instanceClassId = address ? await this.instanceClassId(address, chain) : undefined
      if (address && !instanceClassId) throw new Error("Historical contract instance is missing")
      const classId =
        instanceClassId ??
        (resolvedName ? this.config?.contracts[resolvedName]?.classId : undefined)
      if (!classId) throw new Error("Historical artifact lookup requires a pinned contract class")
      if (address) {
        const cached = await this.tryGetArtifactFromPXE(address, chain.pxe)
        if (cached && (await classIdOf(cached)) === classId) return cached
      }
      return this.artifactForClass(classId, resolvedName)
    }

    if (resolvedName) {
      return getHardcodedArtifact(resolvedName)
    }

    throw new Error(
      `Cannot resolve artifact for address ${address?.toString() ?? "(none provided)"}: ` +
        `it maps to no known contract name, so no bundled artifact applies, and it is not in the ` +
        `PXE cache. Pass a contract name, or register the contract first.`,
    )
  }

  private async artifactForClass(
    classId: string,
    contractName?: ContractName,
  ): Promise<ContractArtifact> {
    if (contractName) {
      const override = this.artifactOverrides.get(contractName)
      if (override && (await classIdOf(override)) === classId) return override
      const bundled = await getHardcodedArtifact(contractName)
      if ((await classIdOf(bundled)) === classId) return bundled
    }
    if (!this.options.resolveClassArtifact) {
      throw new Error(`No artifact for contract class ${classId}`)
    }
    const artifact = await this.options.resolveClassArtifact(classId)
    if ((await classIdOf(artifact)) !== classId)
      throw new Error(`Historical artifact differs from class ${classId}`)
    return artifact
  }

  public getArtifactForClass(
    classId: string,
    contractName: ContractName,
  ): Promise<ContractArtifact> {
    return this.artifactForClass(classId, contractName)
  }

  public getKnownClassIds(contractName: ContractName): Promise<string[]> {
    let known = this.knownClassIds.get(contractName)
    if (!known) {
      known = this.listKnownClassIds(contractName)
      this.knownClassIds.set(contractName, known)
      known.catch(() => this.knownClassIds.delete(contractName))
    }
    return known
  }

  private async listKnownClassIds(contractName: ContractName): Promise<string[]> {
    const override = this.artifactOverrides.get(contractName)
    const bundled = await getHardcodedArtifact(contractName)
    const ids = [
      ...(override ? [await classIdOf(override)] : []),
      await classIdOf(bundled),
      this.config?.contracts[contractName]?.classId,
      ...((await this.options.listClassIds?.(bundled.name)) ?? []),
    ]
    return [...new Set(ids.filter((id): id is string => !!id).map((id) => id.toLowerCase()))]
  }

  public getArtifactForInstance(
    address: AztecAddress,
    fallback: () => Promise<ContractArtifact>,
  ): Promise<ContractArtifact> {
    return resolveInstanceArtifact(this.node, address, fallback, this.options.resolveClassArtifact)
  }

  public async getArtifactForContract(
    contract: ContractName,
    knownAddress?: AztecAddress,
    chain?: ContractChain,
  ): Promise<ContractArtifact> {
    if (knownAddress) {
      return this.fetchArtifact({ contractName: contract, address: knownAddress, chain })
    }

    const cached = this.storage.getArtifactCache().get(contract)
    if (cached) return cached

    const promise = this.fetchArtifact({ contractName: contract })
    this.storage.setArtifactCache(contract, promise)

    promise.catch(() => {
      const cache = this.storage.getArtifactCache()
      if (cache.get(contract) === promise) cache.delete(contract)
    })

    return promise
  }

  public overrideArtifact(contract: ContractName, artifact: ContractArtifact): void {
    this.artifactOverrides.set(contract, artifact)
    this.knownClassIds.delete(contract)
    this.storage.setArtifactCache(contract, Promise.resolve(artifact))
  }

  public async registerContractWithName(contract: ContractName): Promise<void> {
    try {
      const contractAddress = await this.getContractAddress(contract)
      if (!contractAddress) {
        return
      }

      await this.registerContractWithAddress(contractAddress, contract)
    } catch (error) {
      console.error(`Error registering contract ${contract}:`, error)
      throw error
    }
  }

  public registerContractOnce(contract: ContractName): Promise<void> {
    const known = this.nameRegistrations.get(contract)
    if (known) return known
    const registration = this.registerContractWithName(contract).catch(() => {
      this.nameRegistrations.delete(contract)
    })
    this.nameRegistrations.set(contract, registration)
    return registration
  }

  public async registerContractWithAddress(
    contractAddress: AztecAddress,
    contractName?: ContractName,
  ): Promise<void> {
    try {
      const contractInstanceFromPXE = await this.getContractInstanceFromPXE(contractAddress)
      if (contractInstanceFromPXE) {
        const artifact = await this.pxe.getContractArtifact(
          contractInstanceFromPXE.originalContractClassId,
        )
        if (artifact) {
          return
        }
      }

      const contractInstanceFromNode = await this.getContractInstanceFromNode(contractAddress)
      if (!contractInstanceFromNode) {
        throw new Error(`Contract instance not found for contract at ${contractAddress.toString()}`)
      }

      const artifact = await this.fetchArtifact({
        contractName,
        address: contractAddress,
      })

      await registerContractInPXE(this.pxe, contractInstanceFromNode, artifact)

      console.log(
        `Successfully registered contract at ${contractAddress.toString().slice(0, 6)}...`,
      )
    } catch (error) {
      console.error(`Error registering contract at ${contractAddress.toString()}:`, error)
      throw error
    }
  }

  public registerUserAccount(
    instance: ContractInstanceWithAddress,
    secretKey: Fr,
    contractName: ContractName | undefined,
    pxe: PXE,
  ): Promise<void> {
    let registrations = this.accountRegistrations.get(pxe)
    if (!registrations) this.accountRegistrations.set(pxe, (registrations = new Map()))
    const pending = registrations
    const key = instance.address.toString()
    const inFlight = pending.get(key)
    if (inFlight) return inFlight
    const run = this.doRegisterUserAccount(instance, secretKey, contractName, pxe).finally(() => {
      if (pending.get(key) === run) pending.delete(key)
    })
    pending.set(key, run)
    return run
  }

  private async doRegisterUserAccount(
    instance: ContractInstanceWithAddress,
    secretKey: Fr,
    contractName: ContractName | undefined,
    pxe: PXE,
  ): Promise<void> {
    console.log("registerUserAccount...")
    try {
      const address = instance.address

      const existingInstance = await pxe.getContractInstance(address)

      if (!existingInstance) {
        const artifact = await this.artifactForClass(
          instance.currentContractClassId.toString(),
          contractName ?? DEFAULT_CONTRACTS.obsidionAccountAlpha,
        )

        await registerContractInPXE(pxe, instance, artifact)

        console.log(
          `Successfully registered obsidion account contract at ${address
            .toString()
            .slice(0, 6)}...`,
        )
      }

      const registeredAccounts = await pxe.getRegisteredAccounts()
      if (!registeredAccounts.some((acc: CompleteAddress) => acc.address.equals(address))) {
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

        const keys = await deriveKeys(secretKey)
        await pxe.registerAccount(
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
}
