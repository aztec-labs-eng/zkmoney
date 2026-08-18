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
} from "@aztec/stdlib/contract"
import { deriveKeys } from "@aztec/stdlib/keys"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { DEFAULT_CONTRACTS, Network } from "@obsidion/core/constants"
import type {
  ContractServiceConfig,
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

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") Object.values(value).forEach(deepFreeze)
  return Object.freeze(value)
}

/**
 * A contract's `meta` is config carried verbatim from a profile document, so it is JSON and a
 * round-trip reproduces it exactly. The type is wider than that (`unknown` values), and a
 * hand-built snapshot holding a bigint or a Date would be mangled or rejected by the round-trip —
 * so say which contract broke rather than surfacing a bare serializer error.
 */
function cloneMeta(contract: string, meta: Record<string, unknown>): Record<string, unknown> {
  try {
    return deepFreeze(JSON.parse(JSON.stringify(meta)) as Record<string, unknown>)
  } catch (error) {
    throw new Error(
      `Config snapshot: ${contract}.meta must be JSON data (${(error as Error).message})`,
    )
  }
}

/** Two pointers at the same manifest stream — the client only needs rebuilding when they differ. */
function sameOxideProfile(a: OxideEnvProfile | null, b: OxideEnvProfile | null): boolean {
  if (!a || !b) return a === b
  return (
    a.manifestUrl === b.manifestUrl &&
    a.version === b.version &&
    a.expectedGitSha === b.expectedGitSha
  )
}

/**
 * A mainnet profile-mode read needed the oxide manifest's tuple and none resolved. Distinct from
 * "contract not deployed", which catch-all callers may legitimately swallow: this one is an
 * outage or a configuration fault, and either way the read must surface, not degrade.
 */
export class OxideTupleUnresolvedError extends Error {}

/**
 * Simplified service for managing contract artifacts and instances
 */
export class ContractService {
  /** Test-injected artifact substitutions (overrideArtifact); consulted on every resolution path. */
  private artifactOverrides = new Map<ContractName, ContractArtifact>()
  private node: AztecNode
  private pxe: PXE
  private network: Network
  private storage: IContractServiceStorage
  private options: ContractServiceOptions
  private fetch: FetchFunction
  /** Where addresses come from: a config snapshot, or the caller's ledger. */
  private readonly source: "profile" | "local-ledger"
  // Profile mode's truth. `config` and its derived address map swap together, last, in
  // applyConfig — a reader between them would see a snapshot that disagrees with its own map.
  private config: ContractServiceConfig | null = null
  private configAddresses: ReadonlyMap<ContractName, AztecAddress> = new Map()
  /** Bumped by every applied config. Reads that span an await use it to detect a swap under them. */
  private configGeneration = 0
  // Oxide env-registry overlay: profile resolved at construction; client is
  // lazy (construction never fetches) and owns the applied tuple. Reads
  // overlay oxide-owned values at READ TIME — storage always keeps raw
  // ledger values, so resetInstance()/manifest-down launches can never
  // serve persisted-but-stale oxide data as source truth.
  private oxideProfile: OxideEnvProfile | null = null
  private oxideClient: OxideEnvRegistryClient | null = null
  // Singleton instance
  private static instance: ContractService | null = null

  /**
   * Get or create the singleton instance.
   *
   * @param storage - Storage implementation (required)
   * @param node - Aztec node instance
   * @param pxe - PXE instance
   * @param network - Network (testnet, sandbox, mainnet)
   * @param options - Contract service options; `source` picks where addresses come from
   *
   * Callers that never touch L2 contracts can omit `storage`, `node`, and `pxe` — methods that
   * need them throw at call time.
   *
   * @example
   * // Profile mode (both wallets, backend services)
   * const service = ContractService.getInstance(storage, node, pxe, network, {
   *   source: "profile",
   *   config: snapshot,
   * })
   *
   * @example
   * // Local-ledger mode (deploy tooling, test harnesses)
   * const service = ContractService.getInstance(storage, node, pxe, network, {
   *   source: "local-ledger",
   *   useHardcodedArtifact: true,
   * })
   */
  public static getInstance(
    storage?: IContractServiceStorage,
    node?: AztecNode,
    pxe?: PXE,
    network?: Network,
    options?: ContractServiceOptions,
  ): ContractService {
    if (ContractService.instance) {
      return ContractService.instance
    }

    // First call creates the singleton — callers that never touch L2 contracts
    // can omit storage/node/pxe. Full L2 callers must provide all three.
    if (!storage && !network) {
      throw new Error("First call to getInstance requires at least storage or network parameter")
    }

    ContractService.instance = new ContractService(storage, node, pxe, network, options)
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
    options?: ContractServiceOptions,
  ) {
    this.storage = storage!
    this.node = node!
    this.pxe = pxe!
    this.network = network
    // A runtime guard for JS callers — the type already requires `source`.
    if (options?.source !== "profile" && options?.source !== "local-ledger") {
      throw new Error(
        'ContractServiceOptions.source is required: "profile" (a config snapshot supplies ' +
          'addresses) or "local-ledger" (the caller writes them into storage).',
      )
    }
    this.options = options
    // Use provided fetch function or default to global fetch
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

    this.oxideProfile = resolveOxideEnvProfile(network, this.oxideOverride(this.config))
  }

  /**
   * The oxide pointer to resolve from. An explicit option wins outright, `null` included; else a
   * config snapshot decides for its version, `null` included; else the per-network default applies.
   */
  private oxideOverride(config: ContractServiceConfig | null): OxideEnvProfile | null | undefined {
    if (this.options.oxideEnvProfile !== undefined) return this.options.oxideEnvProfile
    return config ? config.oxide : undefined
  }

  /**
   * The positional network gates mainnet strictness, so a snapshot for a different chain must
   * never install silently.
   */
  private requireMatchingNetwork(config: ContractServiceConfig): void {
    if (config.network !== this.network) {
      throw new Error(
        `Config snapshot is for network "${config.network}" but this ContractService is on ` +
          `"${this.network}"`,
      )
    }
  }

  /**
   * A private copy of the caller's snapshot. The caller keeps its own reference, and a later
   * mutation through it would otherwise desync `config` from `configAddresses` and defeat the next
   * `applyConfig` diff.
   *
   * `meta` gets a deep frozen copy rather than a shared reference. Both halves matter, and both
   * exist because ClaimFPC's policy cache keys on the manifest object's identity: copying stops a
   * caller's own mutation from reaching the cached object, and freezing stops one made through
   * `getRegistryContractMetadata`, which hands the internal object straight out. Either would
   * leave that cache serving a policy the metadata no longer states.
   */
  private static snapshotOf(config: ContractServiceConfig): ContractServiceConfig {
    const contracts: ContractServiceConfig["contracts"] = {}
    for (const [name, entry] of Object.entries(config.contracts)) {
      if (!entry) continue
      contracts[name as ContractName] = {
        ...entry,
        ...(entry.meta === undefined ? {} : { meta: cloneMeta(name, entry.meta) }),
      }
    }
    return { ...config, contracts, l1: { ...config.l1 }, oxide: config.oxide && { ...config.oxide } }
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

  /**
   * Run a read that touches config-derived state more than once, and redo it if a config was
   * applied while it was suspended — otherwise the pieces can come from either side of the swap.
   * Any read that awaits between two such touches needs this; a single synchronous touch does not.
   *
   * Convergence, stated honestly: this settles once applies stop. v1 acquires config at boot, so
   * they do. A future watcher applying without pause could starve a reader here.
   */
  private async sameGeneration<T>(read: () => Promise<T>): Promise<T> {
    for (;;) {
      const generation = this.configGeneration
      const value = await read()
      if (!this.config || generation === this.configGeneration) return value
    }
  }

  /**
   * Profile mode's address view: the snapshot plus the oxide overlay. The snapshot leaves
   * oxide-owned contracts to the manifest, so the overlay supplies `assertedToken` outright
   * rather than substituting an existing row. Name lookup, enumeration and reverse lookup all
   * read this one map, so the three views cannot disagree.
   */
  private async configAddressMap(): Promise<ReadonlyMap<ContractName, AztecAddress>> {
    return this.sameGeneration(async () => {
      const addresses = this.configAddresses
      const tuple = await this.resolveOxideTuple()
      if (!tuple) return addresses
      const overlaid = new Map(addresses)
      overlaid.set(DEFAULT_CONTRACTS.assertedToken, AztecAddress.fromStringUnsafe(tuple.l2Token))
      return overlaid
    })
  }

  /**
   * A contract's address and metadata from one config generation. Read separately they can
   * straddle an `applyConfig` and pair one config's policy manifest with another's address — a
   * policy that parses cleanly and belongs to a different deployment.
   */
  public async getContractRecord(contract: ContractName): Promise<{
    address: AztecAddress | undefined
    meta: Record<string, unknown> | undefined
  }> {
    return this.sameGeneration(async () => {
      const meta = await this.getRegistryContractMetadata(contract)
      const address = await this.getContractAddress(contract)
      return { address, meta }
    })
  }

  /** Addresses in profile mode have one writer; anything else is a caller bug worth surfacing. */
  private requireMutableAddresses(operation: string): void {
    if (this.config) {
      throw new Error(
        `${operation} is unavailable in profile mode — addresses come from the config snapshot, ` +
          "which only applyConfig replaces.",
      )
    }
  }

  private applyQueue: Promise<void> = Promise.resolve()

  /**
   * Replace the config snapshot. Applications run one at a time, and everything a reader can
   * observe changes in one synchronous step at the end, so no read ever sees half of each config.
   * Callers hold the acquisition side (D1) — nothing here polls.
   *
   * A failure before that step leaves the previous addresses and artifact caches untouched. What
   * it can leave behind is a contract already re-registered in PXE, which is additive — the
   * previous config's own registrations are still there and still what reads resolve.
   */
  public async applyConfig(config: ContractServiceConfig): Promise<void> {
    const applied = this.applyQueue.then(() => this.apply(config))
    // The queue must not carry a rejection into the next caller; it still reaches this one.
    this.applyQueue = applied.catch(() => {})
    return applied
  }

  private async apply(incoming: ContractServiceConfig): Promise<void> {
    const previous = this.config
    if (!previous) {
      throw new Error('applyConfig requires source: "profile"')
    }
    this.requireMatchingNetwork(incoming)

    const config = ContractService.snapshotOf(incoming)
    const nextAddresses = ContractService.addressesOf(config)
    const nextProfile = resolveOxideEnvProfile(this.network, this.oxideOverride(config))
    const oxideMoved = !sameOxideProfile(this.oxideProfile, nextProfile)

    const stale: ContractName[] = []
    const toRegister: [ContractName, AztecAddress][] = []

    const touched = new Set<ContractName>([
      ...(Object.keys(previous.contracts) as ContractName[]),
      ...(Object.keys(config.contracts) as ContractName[]),
    ])
    // A moved pointer changes the overlaid address even though neither snapshot carries a row for
    // it — the manifest is where that address lives.
    if (oxideMoved) touched.add(DEFAULT_CONTRACTS.assertedToken)

    for (const name of touched) {
      const before = previous.contracts[name]
      const after = config.contracts[name]
      // Whether an address comes from the manifest or from the snapshot row is itself something a
      // config can change, so the comparison follows the source: switching source always changes
      // the effective address, a manifest-governed one tracks the pointer, and only a
      // snapshot-governed one tracks the row.
      const wasOverlaid = this.oxideProfile !== null && name === DEFAULT_CONTRACTS.assertedToken
      const isOverlaid = nextProfile !== null && name === DEFAULT_CONTRACTS.assertedToken
      const addressChanged =
        wasOverlaid !== isOverlaid
          ? true
          : isOverlaid
            ? oxideMoved
            : before?.address !== after?.address
      if (!addressChanged && before?.classId === after?.classId) continue

      // A new class means the bundled artifact no longer describes what is deployed.
      stale.push(name)
      // Pre-warm PXE with what reads will resolve. A manifest-governed address is not known until
      // the client has fetched, so it is left to whoever registers the contract later.
      const nextAddress = nextAddresses.get(name)
      if (addressChanged && nextAddress && !isOverlaid) {
        toRegister.push([name, nextAddress])
      }
    }

    for (const [name, address] of toRegister) {
      await this.registerContractWithAddress(address, name)
    }

    // Commit: no await below this line, so a reader cannot observe a partly-applied config or
    // repopulate a cache entry from the outgoing one.
    if (oxideMoved) {
      this.oxideClient?.dispose()
      this.oxideClient = null
      this.oxideProfile = nextProfile
    }
    const artifactCache = this.storage.getArtifactCache()
    for (const name of stale) artifactCache.delete(name)
    this.config = config
    this.configAddresses = nextAddresses
    this.configGeneration += 1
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
   * to empty address rows with real funds.
   */
  public getOxideClient(): OxideEnvRegistryClient | null {
    if (!this.oxideProfile) return null
    if (!this.oxideClient) {
      this.oxideClient = new OxideEnvRegistryClient({
        profile: this.oxideProfile,
        fetchFunction: this.fetch,
        // Profile mode re-acquires its config every boot, so a persisted tuple could only ever
        // serve a value the fresh manifest fetch is about to replace.
        storage: this.config ? undefined : this.storage ?? undefined,
        requireProdSchema: this.network === Network.MAINNET,
      })
    }
    return this.oxideClient
  }

  /**
   * Resolve the currently applicable oxide tuple for read-time overlays.
   * Ensures the client lifecycle has started (idempotent, never throws) so
   * boot-time readers that never call initialize() themselves — ens-gateway,
   * the oidc-jwk-cron — still inherit manifest values per process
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

  public async getVersion(): Promise<string> {
    return await this.storage.getLocalVersion()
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

  /**
   * Get L1 contract addresses (token, portal, factory, resolver) for the current network.
   * `token`/`portal` are oxide-owned: when an oxide tuple resolves they come
   * from the manifest (read-time overlay). `factory` is obsidion-owned, absent
   * from the manifest, and comes from the config snapshot. No tuple (manifest
   * down with no cache) → the raw pre-overlay values, whole-source — except
   * mainnet, which fails closed when those raw values are the empty
   * placeholders (no valid deployment to boot against).
   */
  public async getL1Addresses(): Promise<{
    token: string
    portal: string
    factory: string
    resolver: string
  }> {
    const { l1, tuple } = await this.sameGeneration(async () => ({
      l1: await this.getRegistryL1Addresses(),
      tuple: await this.resolveOxideTuple(),
    }))
    if (!tuple) {
      if (this.network === Network.MAINNET) {
        // No oxide tuple and the raw values are the empty/zero placeholders →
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
   * Pre-overlay L1 addresses, straight from the config snapshot — the
   * comparison anchor for reconciliation/roll detection. Most callers want
   * getL1Addresses() instead.
   */
  public async getRegistryL1Addresses(): Promise<{
    token: string
    portal: string
    factory: string
    resolver: string
  }> {
    // A profile carries only the obsidion-owned factory: `token`/`portal` come from the oxide
    // manifest, and no profile field supplies `resolver`. They stay empty here, so getL1Addresses
    // overlays the first two from a tuple and its mainnet guard rejects a read with no tuple.
    if (this.config) {
      return { token: "", portal: "", factory: this.config.l1.factory, resolver: "" }
    }
    throw new Error(
      `No L1 addresses found for network "${this.network}" — a local ledger states none`,
    )
  }

  /**
   * Public, versioned metadata attached to a contract record (for example ClaimFPC's public
   * policy manifest). Served from the config snapshot; a local ledger states none. Address and
   * artifact loading remain typed above — this narrow escape hatch lets higher layers parse
   * contract-specific immutable data without making contracts depend on sdk types.
   */
  public async getRegistryContractMetadata(
    contract: ContractName,
  ): Promise<Record<string, unknown> | undefined> {
    return this.config?.contracts[contract]?.meta
  }

  /**
   * The class id the served config states for a contract, or undefined outside profile mode, where
   * no document states one.
   *
   * Fail-closed on a missing row rather than undefined: the profile describes the deployment, so a
   * version without the requested class is a stale or class-less deployment. Returning undefined there
   * would read as "nothing to check" to a caller that cannot tell the two apart.
   */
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

  /**
   * Register a local contract address directly in the contract map
   * This is useful during tests when contracts are deployed on-the-fly
   * and need to be immediately available to other services
   */
  public async setContractAddress(name: ContractName, address: AztecAddress): Promise<void> {
    this.requireMutableAddresses("setContractAddress")
    // Store in the contract address map
    await this.storage.setContractAddress(name, address)
  }

  public async getContractAddress(contract: ContractName): Promise<AztecAddress | undefined> {
    if (this.config) {
      const address = (await this.configAddressMap()).get(contract)
      // Mainnet has no state where the token address is legitimately unknowable: the profile
      // leaves assertedToken to the manifest, so absent means no oxide tuple resolved. Fail
      // here, where the cause is — the generic "no address" errors downstream fire far from it.
      // Mirrors the L1 guard in getL1Addresses; other networks degrade softly so non-token
      // flows survive a manifest outage, and enumeration stays soft everywhere.
      if (
        address === undefined &&
        contract === DEFAULT_CONTRACTS.assertedToken &&
        this.network === Network.MAINNET
      ) {
        throw new OxideTupleUnresolvedError(
          "mainnet assertedToken is unresolved: no oxide tuple (manifest unreachable or " +
            "incompatible, or no pointer configured) and nothing cached",
        )
      }
      return address
    }

    // Oxide-owned contracts (assertedToken/BOLD → manifest l2Token) are
    // overlaid at read time; storage keeps the raw ledger value (it is the
    // pre-overlay comparison anchor — see getRegistryContractAddress).
    const overlay = await this.oxideOverlayAddress(contract)
    if (overlay) {
      return overlay
    }

    // A local ledger holds exactly what the caller wrote — a miss has nothing to refetch.
    return (await this.storage.getContractAddress(contract)) ?? undefined
  }

  /**
   * Pre-overlay contract address, straight from storage (raw ledger
   * values) — the comparison anchor for reconciliation and the
   * patch-version-bump check. Most callers want getContractAddress() instead.
   */
  public async getRegistryContractAddress(
    contract: ContractName,
  ): Promise<AztecAddress | undefined> {
    if (this.config) return this.configAddresses.get(contract)
    return (await this.storage.getContractAddress(contract)) ?? undefined
  }

  public async getContractAddresses(): Promise<AztecAddress[]> {
    if (this.config) return Array.from((await this.configAddressMap()).values())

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

      // Get the artifact, anchored on the address just resolved so the pair is one generation's.
      const artifact = await this.getArtifactForContract(contract, contractAddress)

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
   * Look the artifact up in the PXE cache. Both lookups answer `undefined` when
   * the entry is simply absent, so anything thrown is a real failure — a dead
   * store or an undecodable buffer — and propagates rather than being reported
   * as a miss.
   */
  private async tryGetArtifactFromPXE(
    address: AztecAddress,
  ): Promise<ContractArtifact | undefined> {
    // No PXE reads as "PXE does not know the instance" — the probe-first anchored order must not
    // break services constructed without one.
    if (!this.pxe) return undefined
    const contractInstance = await this.getContractInstanceFromPXE(address)
    if (!contractInstance) return undefined
    return this.pxe.getContractArtifact(contractInstance.originalContractClassId)
  }

  /**
   * Core artifact resolution - handles both name-based and address-based lookups.
   * Priority: overrides, then — with an explicit address — the PXE probe at that address before
   * the bundled artifact; name-only resolution keeps bundle-first. Resolution is local only;
   * exhausting every source is a hard failure.
   */
  private async fetchArtifact(options: {
    contractName?: ContractName
    address?: AztecAddress
  }): Promise<ContractArtifact> {
    const { contractName, address } = options

    // 1. Try to resolve contract name from address (if not provided)
    let resolvedName = contractName
    if (!resolvedName && address) {
      const contractAddressMap = this.config
        ? await this.configAddressMap()
        : await this.storage.getContractAddressMap()
      for (const [name, addr] of contractAddressMap.entries()) {
        if (addr.equals(address)) {
          resolvedName = name
          break
        }
      }
    }

    // 2. An explicit override outranks every source — it exists to substitute the artifact.
    if (resolvedName) {
      const override = this.artifactOverrides.get(resolvedName)
      if (override) return override
    }

    // 3. An explicit address asks for the INSTANCE's artifact, so the PXE probe outranks the
    //    bundle: mid-transition the bundle is already the incoming class while the instance
    //    still runs the outgoing one. (Our register paths write class and instance together, so
    //    a PXE instance whose artifact is absent is not a state this codebase produces.)
    if (address) {
      const pxeArtifact = await this.tryGetArtifactFromPXE(address)
      if (pxeArtifact) return pxeArtifact
    }

    // 4. Hardcoded artifacts (requires contract name)
    if (this.options.useHardcodedArtifact && resolvedName) {
      const artifact = await getHardcodedArtifact(resolvedName, this.options)
      if (artifact) return artifact
    }

    // 5. PXE by the name-derived address (the explicit-address case was probed above)
    const resolvedAddress = resolvedName ? await this.getContractAddress(resolvedName) : undefined
    if (!address && resolvedAddress) {
      const pxeArtifact = await this.tryGetArtifactFromPXE(resolvedAddress)
      if (pxeArtifact) return pxeArtifact
    }

    // Both local sources are exhausted. The actionable lever depends on whether a
    // name was resolved, not on how the caller entered: an address can acquire a
    // name via the reverse lookup above, and the hardcoded path needs one.
    if (resolvedName) {
      throw new Error(
        `Cannot resolve artifact for "${resolvedName}": not bundled (useHardcodedArtifact is ` +
          `${this.options.useHardcodedArtifact}) and not in the PXE cache. Enable ` +
          `useHardcodedArtifact, or register the contract in PXE first.`,
      )
    }

    throw new Error(
      `Cannot resolve artifact for address ${(address ?? resolvedAddress)?.toString() ?? "(none provided)"}: ` +
        `it maps to no known contract name, so no bundled artifact applies, and it is not in the ` +
        `PXE cache. Pass a contract name, or register the contract first.`,
    )
  }

  /**
   * `knownAddress` anchors the PXE-cache probe when the caller already resolved one. Without it
   * the fetch re-reads the address map, and a config applied in between pairs the caller's name
   * with the new generation's address.
   *
   * An anchored fetch bypasses the shared cache in both directions: the cache holds only
   * name-derived artifacts of the current generation (applyConfig evicts moved names), and a
   * caller holding a pre-commit address must neither read a successor generation's artifact nor
   * write its own stale one where successor readers would share it.
   */
  public async getArtifactForContract(
    contract: ContractName,
    knownAddress?: AztecAddress,
  ): Promise<ContractArtifact> {
    if (knownAddress) {
      return this.fetchArtifact({ contractName: contract, address: knownAddress })
    }

    // Check if already cached
    const cached = this.storage.getArtifactCache().get(contract)
    if (cached) return cached

    // Create and cache promise immediately to prevent duplicate fetches
    const promise = this.fetchArtifact({ contractName: contract })
    this.storage.setArtifactCache(contract, promise)

    // Clear cache on failure so retry is possible — only if the entry is still this promise,
    // so a late rejection cannot evict a successor's in-flight fetch.
    promise.catch(() => {
      const cache = this.storage.getArtifactCache()
      if (cache.get(contract) === promise) cache.delete(contract)
    })

    return promise
  }

  /**
   * Override the cached artifact for a contract. Useful in tests after
   * patching and recompiling a contract with hardcoded addresses.
   */
  public overrideArtifact(contract: ContractName, artifact: ContractArtifact): void {
    this.artifactOverrides.set(contract, artifact)
    this.storage.setArtifactCache(contract, Promise.resolve(artifact))
  }

  public async getArtifactForAddress(address: AztecAddress): Promise<ContractArtifact> {
    // Reverse lookup: find contract name by address
    const contractAddressMap = this.config
      ? await this.configAddressMap()
      : await this.storage.getContractAddressMap()
    for (const [name, addr] of contractAddressMap.entries()) {
      if (addr.equals(address)) {
        // Delegate to the name-based method, keeping the caller's address paired with the name
        // it matched — one generation's pair, never re-derived. Anchored fetches bypass the
        // name cache, so reverse lookups are not deduplicated.
        return this.getArtifactForContract(name, address)
      }
    }

    // Unknown address - fetch directly (no caching, rare case)
    return this.fetchArtifact({ address })
  }

  public async getArtifactHashForContract(contract: ContractName): Promise<string | undefined> {
    // Artifact hashes are deploy-tooling bookkeeping with no profile counterpart — a snapshot
    // identifies a deployment by classId instead. Local-ledger callers seed the cache themselves.
    if (this.config) return undefined
    const artifactHashCache = await this.storage.getArtifactHashCache()
    return artifactHashCache.get(contract) ?? undefined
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
        // Anchor on the instance being registered — a name-only fetch could pair it with an
        // incoming generation's artifact.
        const artifact = await this.getArtifactForContract(
          contractName ?? DEFAULT_CONTRACTS.obsidionAccountAlpha,
          address,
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
          throw new Error(
            `Registered account address ${compAddress.toString()} does not match expected address ${address.toString()}`,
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
    this.requireMutableAddresses("removeContract")
    await this.storage.removeContract(name)
  }

  public async clearCache(): Promise<void> {
    this.artifactOverrides.clear()
    await this.storage.clear()
    // have 1 secs delay
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }

  public async clearArtifactCache(): Promise<void> {
    this.artifactOverrides.clear()
    await this.storage.getArtifactCache().clear()
  }

  public async clearContractAddressMap(): Promise<void> {
    this.requireMutableAddresses("clearContractAddressMap")
    await this.storage.clearContractAddressMap()
  }

  public async forceClearAllCache(): Promise<void> {
    this.artifactOverrides.clear()
    await this.storage.clearAll()
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
}
