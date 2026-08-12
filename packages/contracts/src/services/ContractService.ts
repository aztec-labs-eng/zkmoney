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
import {
  ADDRESS_REGISTRY_URL,
  DEFAULT_CONTRACTS,
  DEFAULT_CONTRACTS_NAME,
  isNetworkScoped,
  Network,
  SERVICE_PORTS,
} from "@obsidion/core/constants"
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

/**
 * An empty registry URL is never a request to disable the registry — `source` expresses that.
 * It reads as one, though, so the refusal names the option instead of failing later at `fetch("")`.
 */
function rejectEmptyRegistryURL(caller: string): never {
  throw new Error(
    `${caller}: addressRegistryURL: "" does not disable the address registry. Pass ` +
      'source: "local-ledger" to answer addresses from a caller-written ledger (with ' +
      "oxideEnvProfile: null to turn the oxide overlay off with it), or supply a real URL.",
  )
}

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
 * Simplified service for managing contract artifacts and instances
 */
export class ContractService {
  private node: AztecNode
  private pxe: PXE
  private network: Network
  private storage: IContractServiceStorage
  private addressRegistryURL: string
  /** One refetch per boot when a known contract misses the cached address map. */
  private missRefetchDone = false
  private options: ContractServiceOptions
  private fetch: FetchFunction
  /** Where addresses come from: the address registry, a config snapshot, or the caller's ledger. */
  private readonly source: "registry" | "profile" | "local-ledger"
  // Profile mode's truth. `config` and its derived address map swap together, last, in
  // applyConfig — a reader between them would see a snapshot that disagrees with its own map.
  private config: ContractServiceConfig | null = null
  private configAddresses: ReadonlyMap<ContractName, AztecAddress> = new Map()
  /** Bumped by every applied config. Reads that span an await use it to detect a swap under them. */
  private configGeneration = 0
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
   *
   * @example
   * // Browser/Node.js (uses global fetch)
   * const service = ContractService.getInstance(storage, node, pxe, network, {
   *   useHardcodedArtifact: false,
   * })
   *
   * @example
   * // React Native with custom fetch and hardcoded artifacts
   * import { fetch } from 'react-native-fetch-api'
   * const service = ContractService.getInstance(storage, node, pxe, network, {
   *   useHardcodedArtifact: true,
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
  ): ContractService {
    if (ContractService.instance) {
      return ContractService.instance
    }

    // First call creates the singleton — callers that only need L1 addresses
    // can omit storage/node/pxe. Full L2 callers must provide all three.
    if (!storage && !network) {
      throw new Error("First call to getInstance requires at least storage or network parameter")
    }

    // A runtime guard, not a lint: an app that resolves its registry URL from an env var with a
    // `?? ""` fallback can produce the empty string without any source literal to grep for.
    if (addressRegistryURL === "") rejectEmptyRegistryURL("getInstance")
    if (options?.addressRegistryURL === "") rejectEmptyRegistryURL("getInstance")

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
    options?: ContractServiceOptions,
  ) {
    this.storage = storage!
    this.node = node!
    this.pxe = pxe!
    this.network = network
    this.addressRegistryURL = addressRegistryURL
    this.options = options || {
      useHardcodedArtifact: false,
    }
    // Use provided fetch function or default to global fetch
    this.fetch = this.options.fetchFunction || globalThis.fetch?.bind(globalThis) || fetch
    this.source = this.options.source ?? "registry"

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
   * policy that parses cleanly and belongs to a different deployment. Metadata is read first
   * because in registry mode that fetch is what populates the address.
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
   * to empty registry rows with real funds.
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

  public getAddressRegistryURL(): string {
    return this.addressRegistryURL
  }

  public async getVersion(): Promise<string> {
    return await this.storage.getLocalVersion()
  }

  public setAddressRegistryURL(url: string): void {
    if (url === "") rejectEmptyRegistryURL("setAddressRegistryURL")
    this.addressRegistryURL = url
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
   * Fetch registry data from the Obsidion registry or use hardcoded addresses.
   *
   * @deprecated Only `source: "registry"` fetches; the other sources own their addresses and
   * get a no-op. The address getters load on demand, so no caller needs to prime them.
   */
  public async fetchAddressesForRegistry(): Promise<void> {
    // Fetching under any other source would pull addresses from a chain version the caller did
    // not choose: the deploy scripts would then "skip" contracts that aren't actually on-chain,
    // and profile mode would mix registry rows into a snapshot.
    if (this.source !== "registry") {
      console.log(`fetchAddressesForRegistry skipped: addresses come from the ${this.source}`)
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

          // Prefer this network's stamp; the flat field carries whichever network deployed last.
          const artifactHash =
            contractData.artifactHashByNetwork?.[this.network] ?? contractData.artifactHash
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
    const { l1, tuple } = await this.sameGeneration(async () => ({
      l1: await this.getRegistryL1Addresses(),
      tuple: await this.resolveOxideTuple(),
    }))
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
    // A profile carries only the obsidion-owned factory: `token`/`portal` come from the oxide
    // manifest, and no profile field supplies `resolver`. They stay empty here, so getL1Addresses
    // overlays the first two from a tuple and its mainnet guard rejects a read with no tuple.
    if (this.config) {
      return { token: "", portal: "", factory: this.config.l1.factory, resolver: "" }
    }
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
   * Public, versioned metadata attached to a registry contract record. Address/artifact loading
   * remains typed above; this narrow escape hatch lets higher layers parse contract-specific
   * immutable data (for example ClaimFPC's public policy manifest) without making contracts depend
   * on sdk types.
   */
  public async getRegistryContractMetadata(
    contract: ContractName,
  ): Promise<Record<string, unknown> | undefined> {
    // Snapshot meta is already per-version, so it needs none of the network-scoping below.
    if (this.config) return this.config.contracts[contract]?.meta
    if (!this.registryData) await this.fetchAddressesForRegistry()
    const version = await this.storage.getLocalVersion()
    const metadata = this.registryData?.[version]?.[contract]
    if (!metadata || typeof metadata !== "object") return undefined

    // Frozen for the same reason the config snapshot's meta is: ClaimFPC caches its parsed policy
    // under the manifest object's identity, so a caller mutating this in place would leave that
    // cache serving a policy the record no longer states. Nothing here writes to it.
    const record = deepFreeze(metadata as Record<string, unknown>)
    const manifests = record.policyManifest
    if (!manifests || typeof manifests !== "object") return record

    const manifestRecord = manifests as Record<string, unknown>
    if (!isNetworkScoped(manifestRecord)) return record
    return deepFreeze({ ...record, policyManifest: manifestRecord[this.network] })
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

  private async loadContractsIfNeeded(): Promise<void> {
    if (this.source !== "registry") return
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
    if (this.config) {
      return (await this.configAddressMap()).get(contract)
    }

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
    if (this.config) return this.configAddresses.get(contract)
    await this.loadContractsIfNeeded()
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
   * Look the artifact up in the PXE cache. Both lookups answer `undefined` when
   * the entry is simply absent, so anything thrown is a real failure — a dead
   * store or an undecodable buffer — and propagates rather than being reported
   * as a miss.
   */
  private async tryGetArtifactFromPXE(
    address: AztecAddress,
  ): Promise<ContractArtifact | undefined> {
    const contractInstance = await this.getContractInstanceFromPXE(address)
    if (!contractInstance) return undefined
    return this.pxe.getContractArtifact(contractInstance.originalContractClassId)
  }

  /**
   * Core artifact resolution - handles both name-based and address-based lookups.
   * Priority: 1) Hardcoded artifacts, 2) PXE cache. Resolution is local only;
   * exhausting both is a hard failure.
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
      `Cannot resolve artifact for address ${resolvedAddress?.toString() ?? "(none provided)"}: ` +
        `it maps to no known contract name, so no bundled artifact applies, and it is not in the ` +
        `PXE cache. Pass a contract name, or register the contract first.`,
    )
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
    const contractAddressMap = this.config
      ? await this.configAddressMap()
      : await this.storage.getContractAddressMap()
    for (const [name, addr] of contractAddressMap.entries()) {
      if (addr.equals(address)) {
        // Delegate to name-based method (which has its own cache)
        return this.getArtifactForContract(name)
      }
    }

    // Unknown address - fetch directly (no caching, rare case)
    return this.fetchArtifact({ address })
  }

  public async getArtifactHashForContract(contract: ContractName): Promise<string | undefined> {
    // Artifact hashes are a registry-document field with no profile counterpart — a snapshot
    // identifies a deployment by classId instead.
    if (this.config) return undefined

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
    await this.storage.clear()
    // have 1 secs delay
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }

  public async clearArtifactCache(): Promise<void> {
    await this.storage.getArtifactCache().clear()
  }

  public async clearContractAddressMap(): Promise<void> {
    this.requireMutableAddresses("clearContractAddressMap")
    await this.storage.clearContractAddressMap()
  }

  public async forceClearAllCache(): Promise<void> {
    await this.storage.clearAll()
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
}
