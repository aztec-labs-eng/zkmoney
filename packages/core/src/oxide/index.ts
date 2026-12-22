import { MAINNET_ENS_DOMAIN, MAINNET_ENTRY_POINT, Network } from "../constants/index.js"
import { WalletError } from "../errors/index.js"
import type {
  FetchFunction,
  OxideEnvProfile,
  OxideEnvTuple,
  OxideFeature,
  OxideTokenImmutablesData,
} from "../types/index.js"
import {
  bridgeByToken,
  deploymentOfTuples,
  type OxideBridge,
  type OxideDeployment,
} from "./deployment.js"
import { parsePriorSipaGenerations } from "./sipaGenerations.js"
import {
  L1_ADDRESS,
  L2_ADDRESS,
  isWellFormedNonZeroL1Address,
  requireNonZeroL1Address,
  requireNonZeroL2Address,
} from "./address.js"
import { OxideManifestValidationError, requirePattern } from "./validation.js"

export { L1RpcSimulationUnsupportedError, assertL1RpcSimulates } from "./l1RpcSimulation.js"
export { isAllZeroHex, requireNonZeroL1Address, requireNonZeroL2Address } from "./address.js"
export { OxideManifestValidationError } from "./validation.js"
export * from "./deployment.js"
export * from "./holdings.js"
export * from "./profileHoldings.js"
export * from "./spotHoldings.js"
export { sipaFactoryFor, sipaGenerationOf, sipaGenerations } from "./sipaGenerations.js"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function requireHttpUrl(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new OxideManifestValidationError(`oxide env registry: ${field} is not a string`)
  }
  try {
    const { protocol } = new URL(value)
    if (protocol !== "https:" && protocol !== "http:") throw new Error()
  } catch {
    throw new OxideManifestValidationError(
      `oxide env registry: ${field} is not a well-formed http(s) URL (got ${JSON.stringify(
        value,
      )})`,
    )
  }
  return value
}

function feeJar(fees: unknown): string | undefined {
  if (!isRecord(fees) || fees.jar === undefined) return undefined
  return requireNonZeroL1Address(fees.jar, "fees.jar")
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function requireIsoTimestamp(value: unknown, field: string): { iso: string; ms: number } {
  const iso = requirePattern(value, /^\d{4}-\d{2}-\d{2}T/, field)
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) {
    throw new OxideManifestValidationError(
      `oxide env registry: ${field} is not parseable (got ${JSON.stringify(iso)})`,
    )
  }
  return { iso, ms }
}

function optionalDecimal(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value)
  return typeof value === "string" && /^\d+$/.test(value) ? value : undefined
}

export interface ExtractOxideEnvTupleOptions {
  requireProdSchema?: boolean
  expectedGitSha?: string
}

export function pinnedEntryPolicy(pin: {
  network: Network
  expectedGitSha?: string
}): ExtractOxideEnvTupleOptions | undefined {
  return pin.network === Network.MAINNET ? { requireProdSchema: true } : undefined
}

export function assertProdOxideTuple(
  tuple: OxideEnvTuple,
  opts: ExtractOxideEnvTupleOptions,
): void {
  if (opts.requireProdSchema) {
    if (!/^\d+$/.test(tuple.rollupVersion ?? "")) {
      throw new OxideManifestValidationError(
        `oxide env registry: mainnet manifest has a missing or non-numeric rollupVersion ` +
          `(got ${JSON.stringify(tuple.rollupVersion)})`,
      )
    }
    requireNonZeroL1Address(tuple.registry, "registry")
    requireNonZeroL1Address(tuple.plainWithdrawalExecutor, "plainWithdrawalExecutor")
    requireNonZeroL2Address(tuple.l2Broadcaster, "l2Broadcaster")
    requireHttpUrl(tuple.resolverGatewayUrl, "resolverGatewayUrl")
    if (tuple.forwardingTable !== undefined) {
      requireNonZeroL1Address(tuple.resolverOperator, "resolverOperator")
    }
    requireNonZeroL1Address(tuple.token, "token")
    requireNonZeroL1Address(tuple.portal, "portal")
    requireNonZeroL2Address(tuple.l2Token, "l2Token")
    if (tuple.swapEscrowFactoryV2 !== undefined) {
      requireNonZeroL1Address(tuple.swapEscrowFactoryV2, "swapEscrowFactoryV2")
    }
    if (tuple.skyEscrowFactory !== undefined) {
      requireNonZeroL1Address(tuple.skyEscrowFactory, "skyEscrowFactory")
    }
    if (tuple.acrossBridgeEscrowFactory !== undefined) {
      requireNonZeroL1Address(tuple.acrossBridgeEscrowFactory, "acrossBridgeEscrowFactory")
    }
    if (tuple.cctpBridgeEscrowFactory !== undefined) {
      requireNonZeroL1Address(tuple.cctpBridgeEscrowFactory, "cctpBridgeEscrowFactory")
    }
  }
  if (opts.expectedGitSha && tuple.gitSha !== opts.expectedGitSha) {
    throw new OxideManifestValidationError(
      `oxide env registry: mainnet manifest gitSha ${JSON.stringify(tuple.gitSha)} != expected ` +
        `${JSON.stringify(opts.expectedGitSha)} — same-sha parity is enforced on mainnet.`,
    )
  }
}

export function oxideManifestEntries(manifest: unknown): Record<string, unknown>[] {
  return oxideManifestGroups(manifest).flat()
}

export function oxideManifestGroups(manifest: unknown): Record<string, unknown>[][] {
  if (!isRecord(manifest)) {
    throw new OxideManifestValidationError("oxide env registry: manifest is not an object")
  }
  if (manifest.schemaVersion !== "4" && manifest.schemaVersion !== "5") {
    throw new OxideManifestValidationError(
      `oxide env registry: unsupported schemaVersion ${JSON.stringify(
        manifest.schemaVersion,
      )} (expected "4" or "5")`,
    )
  }
  if (!Array.isArray(manifest.deployments)) {
    throw new OxideManifestValidationError("oxide env registry: missing deployments array")
  }
  const deployments = manifest.deployments.map((entry, i) => {
    if (!isRecord(entry)) {
      throw new OxideManifestValidationError(
        `oxide env registry: deployments[${i}] is not an object`,
      )
    }
    return entry
  })
  requireUnique(deployments, "label")
  const groups =
    manifest.schemaVersion === "4"
      ? deployments.map((entry) => [entry])
      : deployments.map(bridgeEntries)
  requireUnique(groups.flat(), "portal")
  return groups
}

function bridgeEntries(deployment: Record<string, unknown>, i: number): Record<string, unknown>[] {
  const { bridges, ...shared } = deployment
  if (!Array.isArray(bridges) || bridges.length === 0) {
    throw new OxideManifestValidationError(`oxide env registry: deployments[${i}] lists no bridges`)
  }
  return bridges.map((bridge, j) => {
    if (!isRecord(bridge)) {
      throw new OxideManifestValidationError(
        `oxide env registry: deployments[${i}].bridges[${j}] is not an object`,
      )
    }
    return { ...shared, ...bridge }
  })
}

function requireUnique(entries: Record<string, unknown>[], key: "portal" | "label"): void {
  const seen = new Map<string, number>()
  entries.forEach((entry, i) => {
    const value = entry[key]
    if (typeof value !== "string") return
    const id = key === "portal" ? value.toLowerCase() : value
    const first = seen.get(id)
    if (first !== undefined) {
      throw new OxideManifestValidationError(
        `oxide env registry: deployments[${first}] and deployments[${i}] share ${key} ${value}`,
      )
    }
    seen.set(id, i)
  })
}

function samePortal(entry: Record<string, unknown>, portal: string): boolean {
  return typeof entry.portal === "string" && entry.portal.toLowerCase() === portal.toLowerCase()
}

export function selectDeployment(
  manifest: unknown,
  pin: { portal: string },
): Record<string, unknown> {
  const deployments = oxideManifestEntries(manifest)
  const hit = deployments.find((entry) => samePortal(entry, pin.portal))
  if (!hit) throw missingPin(deployments, pin.portal)
  return hit
}

function missingPin(
  entries: Record<string, unknown>[],
  portal: string,
): OxideManifestValidationError {
  const available = entries.map((entry) => String(entry.portal)).join(", ") || "none"
  return new OxideManifestValidationError(
    `oxide env registry: no deployment for pinned portal ${portal} (available: ${available}) ` +
      "— profile fix or app update may be required",
  )
}

export function parseDeployment(entry: Record<string, unknown>): {
  tuple: OxideEnvTuple
  timestampMs: number
} {
  const { iso: updatedAt, ms: timestampMs } = requireIsoTimestamp(entry.updatedAt, "updatedAt")
  const tuple: OxideEnvTuple = {
    version: requirePattern(entry.label, /\S/, "label"),
    gitSha: optionalString(entry.gitSha) ?? "",
    timestamp: updatedAt,
    deployedAt: requireIsoTimestamp(entry.deployedAt, "deployedAt").iso,
    deployedAtBlock: optionalDecimal(entry.deployedAtBlock),
    portal: requirePattern(entry.portal, L1_ADDRESS, "portal"),
    token: requirePattern(entry.token, L1_ADDRESS, "token"),
    underlying: requirePattern(entry.underlying ?? entry.token, L1_ADDRESS, "underlying"),
    bridgeKey: optionalString(entry.key),
    bridgeId: optionalString(entry.bridgeId),
    l2Token: requirePattern(entry.l2Token, L2_ADDRESS, "l2Token"),
    l2TokenImmutables: parseTokenImmutables(entry.l2TokenImmutables, entry.portal),
    enclaveUrl: requireHttpUrl(entry.enclaveUrl, "enclaveUrl"),
    pcr0: optionalString(entry.pcr0) ?? "",
    rollupVersion: requirePattern(entry.rollupVersion, /^\d+$/, "rollupVersion"),
    chainId: requirePattern(entry.chainId, /^[1-9]\d*$/, "chainId"),
    certManager: optionalString(entry.certManager),
    nitroValidator: optionalString(entry.nitroValidator),
    registry: optionalString(entry.nameRegistry),
    accountMetadataRegistry: optionalString(entry.accountMetadataRegistry),
    accountFactory: optionalString(entry.accountFactory),
    registrationController: optionalString(entry.registrationController),
    namePortal: optionalString(entry.namePortal),
    paymaster: optionalString(entry.paymaster),
    entryPoint: optionalString(entry.entryPoint),
    ensDomain: optionalString(entry.ensDomain),
    sipaFactory: optionalString(entry.sipaFactory),
    depositSIPAFactory: optionalString(entry.depositSIPAFactory),
    registrationSIPAFactory: optionalString(entry.registrationSIPAFactory),
    addPasskeySIPAFactory: optionalString(entry.addPasskeySIPAFactory),
    sipaRecoveryProtocol: sipaRecoveryProtocol(entry.sipaRecoveryProtocol),
    sipaResolver: optionalString(entry.sipaResolver),
    resolverProofVerifier: optionalString(entry.resolverProofVerifier),
    resolverGatewayUrl: optionalString(entry.resolverGatewayUrl),
    resolverOperator: optionalString(entry.resolverOperator),
    depositSIPAImplementation: optionalString(entry.depositSIPAImplementation),
    registrationSIPAImplementation: optionalString(entry.registrationSIPAImplementation),
    addPasskeySIPAImplementation: optionalString(entry.addPasskeySIPAImplementation),
    forwardingTable: optionalString(entry.forwardingTable),
    feeToken: optionalString(entry.feeToken),
    depositSubsidy: optionalString(entry.depositSubsidy),
    withdrawalSubsidy: optionalString(entry.withdrawalSubsidy),
    proverSubsidy: optionalString(entry.proverSubsidy),
    plainWithdrawalExecutor: optionalString(entry.plainWithdrawalExecutor),
    stablecoinWithdrawalExecutor: optionalString(entry.stablecoinWithdrawalExecutor),
    stablecoinWithdrawalSubsidy: optionalString(entry.stablecoinWithdrawalSubsidy),
    l2Broadcaster: optionalString(entry.l2Broadcaster),
    frozenNotesRefundVerifier: optionalString(entry.frozenNotesRefundVerifier),
    frozenDepositRefundVerifier: optionalString(
      entry.frozenDepositsRefundVerifier ?? entry.frozenDepositRefundVerifier,
    ),
    unprocessedDepositRefundVerifier: optionalString(entry.unprocessedDepositRefundVerifier),
    frozenNotesRefundVkSha256: optionalString(entry.frozenNotesRefundVkSha256),
    frozenDepositRefundVkSha256: optionalString(
      entry.frozenDepositsRefundVkSha256 ?? entry.frozenDepositRefundVkSha256,
    ),
    swapEscrowFactoryV2:
      optionalString(entry.swapEscrowFactoryV2) ??
      featureFactory(entry.features, entry.bridgeId, "swap", "swapEscrowFactory"),
    skyEscrowFactory: optionalString(entry.skyEscrowFactory),
    acrossBridgeEscrowFactory:
      optionalString(entry.acrossBridgeEscrowFactory) ??
      featureFactory(entry.features, entry.bridgeId, "across", "acrossBridgeEscrowFactory"),
    cctpBridgeEscrowFactory:
      optionalString(entry.cctpBridgeEscrowFactory) ??
      featureFactory(entry.features, entry.bridgeId, "cctp", "cctpBridgeEscrowFactory"),
    features: parseFeatures(entry.features),
    operationExecutor: optionalString(entry.operationExecutor),
    fpcFunder: optionalString(entry.fpcFunder),
    fpcBeneficiary: optionalString(entry.fpcBeneficiary),
    fpcBeneficiarySalt: optionalString(entry.fpcBeneficiarySalt),
    feeJar: feeJar(entry.fees),
  }
  const prior = parsePriorSipaGenerations(entry, timestampMs)
  if (prior.length) tuple.priorSipaGenerations = prior
  return { tuple: Object.freeze(tuple), timestampMs }
}

function parseTokenImmutables(
  value: unknown,
  portal: unknown,
): Readonly<OxideTokenImmutablesData> | undefined {
  if (value === undefined) return undefined
  const field = "l2TokenImmutables"
  if (!isRecord(value)) {
    throw new OxideManifestValidationError(`oxide env registry: ${field} is not an object`)
  }
  const tokenPortal = requireNonZeroL1Address(value.portal, `${field}.portal`)
  if (typeof portal !== "string" || tokenPortal.toLowerCase() !== portal.toLowerCase()) {
    throw new OxideManifestValidationError(
      `oxide env registry: ${field}.portal differs from portal`,
    )
  }
  const teeRegistry = requireNonZeroL1Address(value.teeRegistry, `${field}.teeRegistry`)
  const text = (key: "name" | "symbol"): string => {
    const text = value[key]
    if (typeof text !== "string" || new TextEncoder().encode(text).length > 31) {
      throw new OxideManifestValidationError(
        `oxide env registry: ${field}.${key} must be a string of at most 31 UTF-8 bytes`,
      )
    }
    return text
  }
  const decimals = value.decimals
  if (
    typeof decimals !== "number" ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 255
  ) {
    throw new OxideManifestValidationError(`oxide env registry: ${field}.decimals must fit in a u8`)
  }
  const maxNoteAmount = requirePattern(
    value.maxNoteAmount,
    /^(0|[1-9]\d*)$/,
    `${field}.maxNoteAmount`,
  )
  if (BigInt(maxNoteAmount) >= 1n << 128n) {
    throw new OxideManifestValidationError(
      `oxide env registry: ${field}.maxNoteAmount must fit in a u128`,
    )
  }
  return Object.freeze({
    portal: tokenPortal,
    teeRegistry,
    name: text("name"),
    symbol: text("symbol"),
    decimals,
    maxNoteAmount,
  })
}

const isStringRecord = (value: unknown): value is Record<string, string> =>
  isRecord(value) && Object.values(value).every((v) => typeof v === "string")

type FeatureVariable = string | number | boolean

const isFeatureVariable = (value: unknown): value is FeatureVariable =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean"

function featureVariables(value: unknown): Readonly<Record<string, FeatureVariable>> | undefined {
  if (value === undefined) return Object.freeze({})
  if (!isRecord(value)) return undefined
  return Object.freeze(
    Object.fromEntries(
      Object.entries(value).filter((e): e is [string, FeatureVariable] => isFeatureVariable(e[1])),
    ),
  )
}

function parseFeatures(value: unknown): readonly OxideFeature[] | undefined {
  if (!isRecord(value)) return undefined
  return Object.freeze(
    Object.entries(value).flatMap(([id, feature]) =>
      isRecord(feature) &&
      typeof feature.project === "string" &&
      /\S/.test(feature.project) &&
      isStringRecord(feature.bridges) &&
      isStringRecord(feature.contracts) &&
      featureVariables(feature.variables)
        ? [
            Object.freeze({
              id,
              project: feature.project,
              bridges: Object.freeze({ ...feature.bridges }),
              contracts: Object.freeze({ ...feature.contracts }),
              variables: featureVariables(feature.variables)!,
            }),
          ]
        : [],
    ),
  )
}

function featureFactory(
  features: unknown,
  bridgeId: unknown,
  project: string,
  contract: string,
): string | undefined {
  if (typeof bridgeId !== "string") return undefined
  const matches = (parseFeatures(features) ?? []).filter(
    (feature) => feature.project === project && Object.values(feature.bridges).includes(bridgeId),
  )
  if (matches.length > 1) {
    const ids = matches.map((feature) => feature.id).join(", ")
    throw new OxideManifestValidationError(
      `oxide env registry: bridge ${bridgeId} has more than one ${project} feature (${ids})`,
    )
  }
  return optionalString(matches[0]?.contracts[contract])
}

function sipaRecoveryProtocol(value: unknown): "legacy-eoa" | "account" {
  if (value === undefined || value === "legacy-eoa") return "legacy-eoa"
  if (value === "account") return "account"
  throw new Error("Unknown SIPA recovery protocol")
}

function isCurrentProtocol(entry: Record<string, unknown>): boolean {
  return entry.plainWithdrawalExecutor !== undefined
}

export function migrationSources(
  manifest: unknown,
  pinned: OxideEnvTuple,
  sourcePortals: ReadonlySet<string> = new Set(),
): OxideEnvTuple[] {
  return oxideManifestEntries(manifest)
    .filter(
      (entry) =>
        typeof entry.portal === "string" &&
        sourcePortals.has(entry.portal.toLowerCase()) &&
        !samePortal(entry, pinned.portal) &&
        isCurrentProtocol(entry),
    )
    .map((entry) => parseDeployment(entry).tuple)
}

export function retiredRollupSources(manifest: unknown, pinned: OxideEnvTuple): OxideEnvTuple[] {
  return oxideManifestEntries(manifest)
    .filter((entry) => sameLineage(entry, pinned))
    .map((entry) => parseDeployment(entry).tuple)
    .filter((tuple) => isRetiredRollupSource(tuple, pinned))
}

export function isRetiredRollupSource(tuple: OxideEnvTuple, pinned: OxideEnvTuple): boolean {
  return (
    sameLineage({ chainId: tuple.chainId, nameRegistry: tuple.registry }, pinned) &&
    tuple.rollupVersion !== pinned.rollupVersion &&
    isWellFormedNonZeroL1Address(tuple.accountFactory) &&
    isWellFormedNonZeroL1Address(tuple.namePortal)
  )
}

function sameLineage(entry: Record<string, unknown>, pinned: OxideEnvTuple): boolean {
  return (
    entry.chainId === pinned.chainId &&
    typeof pinned.registry === "string" &&
    typeof entry.nameRegistry === "string" &&
    entry.nameRegistry.toLowerCase() === pinned.registry.toLowerCase()
  )
}

export function extractPinnedOxideEnvTuple(
  manifest: unknown,
  profile: Pick<OxideEnvProfile, "portal">,
  opts?: ExtractOxideEnvTupleOptions,
): { tuple: OxideEnvTuple; timestampMs: number } {
  if (!opts) return parseDeployment(selectDeployment(manifest, { portal: profile.portal }))
  const { pinned, timestampMs } = pinnedOxideDeployment(manifest, profile, opts)
  return { tuple: pinned.tuple, timestampMs }
}

export interface PinnedOxideDeployment {
  deployment: OxideDeployment
  pinned: OxideBridge
  timestampMs: number
}

export function pinnedOxideDeployment(
  manifest: unknown,
  profile: Pick<OxideEnvProfile, "portal">,
  opts?: ExtractOxideEnvTupleOptions,
): PinnedOxideDeployment {
  const groups = oxideManifestGroups(manifest)
  const group = groups.find((entries) => entries.some((entry) => samePortal(entry, profile.portal)))
  if (!group) throw missingPin(groups.flat(), profile.portal)
  const parsed = group.map(parseDeployment)
  const tuples = parsed.map(({ tuple }) => tuple) as [OxideEnvTuple, ...OxideEnvTuple[]]
  const deployment = deploymentOfTuples(tuples)
  if (opts) {
    for (const tuple of tuples) assertProdOxideTuple(tuple, opts)
    assertProdOxideDeployment(deployment, opts)
  }
  const index = group.findIndex((entry) => samePortal(entry, profile.portal))
  return { deployment, pinned: deployment.bridges[index]!, timestampMs: parsed[index]!.timestampMs }
}

export function assertProdOxideDeployment(
  deployment: OxideDeployment,
  opts: ExtractOxideEnvTupleOptions,
): void {
  if (!opts.requireProdSchema) return
  const tokens = new Set<string>()
  for (const bridge of deployment.bridges) {
    const underlying = requireNonZeroL1Address(bridge.underlying, "underlying").toLowerCase()
    if (tokens.has(underlying)) {
      throw new OxideManifestValidationError(
        `oxide env registry: deployment ${deployment.label} lists two bridges for token ${bridge.underlying}`,
      )
    }
    tokens.add(underlying)
  }
  if (deployment.forwardingTable !== undefined) {
    requireNonZeroL1Address(deployment.forwardingTable, "forwardingTable")
  }
  if (deployment.feeToken !== undefined) {
    requireNonZeroL1Address(deployment.feeToken, "feeToken")
    if (!bridgeByToken(deployment, deployment.feeToken)) {
      throw new OxideManifestValidationError(
        `oxide env registry: deployment ${deployment.label} has no bridge for its fee token ${deployment.feeToken}`,
      )
    }
  }
}

export function oxideManifestDeployments(
  manifest: unknown,
  opts?: ExtractOxideEnvTupleOptions,
): OxideDeployment[] {
  return oxideManifestGroups(manifest).flatMap((group) => {
    try {
      const tuples = group.map((entry) => parseDeployment(entry).tuple) as [
        OxideEnvTuple,
        ...OxideEnvTuple[],
      ]
      const deployment = deploymentOfTuples(tuples)
      if (opts) {
        for (const tuple of tuples) assertProdOxideTuple(tuple, opts)
        assertProdOxideDeployment(deployment, opts)
      }
      return [deployment]
    } catch {
      return []
    }
  })
}

export interface LoadOxideManifestOpts extends OxideManifestPin, FetchOxideManifestOpts {
  manifestUrl: string
}

export interface OxideManifestPin {
  portal: string
  network: Network
  expectedGitSha?: string
}

export interface FetchOxideManifestOpts {
  fetchImpl?: FetchFunction
  cache?: "no-cache"
}

export async function fetchOxideManifest(
  manifestUrl: string,
  opts: FetchOxideManifestOpts = {},
): Promise<unknown> {
  const load = opts.fetchImpl ?? fetch
  const response = await (opts.cache ? load(manifestUrl, { cache: opts.cache }) : load(manifestUrl))
  if (!response.ok) {
    throw new WalletError(
      "config.unread",
      `oxide manifest HTTP ${response.status} (${manifestUrl})`,
    )
  }
  return response.json()
}

function overlayMainnet(tuple: OxideEnvTuple): OxideEnvTuple {
  return Object.freeze({
    ...tuple,
    entryPoint: MAINNET_ENTRY_POINT,
    ensDomain: tuple.ensDomain?.trim() || MAINNET_ENS_DOMAIN,
  })
}

export function manifestTuple(manifest: unknown, pin: OxideManifestPin): OxideEnvTuple {
  const { tuple } = extractPinnedOxideEnvTuple(manifest, pin, pinnedEntryPolicy(pin))
  if (pin.network !== Network.MAINNET) return tuple
  return overlayMainnet(tuple)
}

export function manifestDeployment(
  manifest: unknown,
  pin: OxideManifestPin,
): PinnedOxideDeployment {
  const pinned = pinnedOxideDeployment(manifest, pin, pinnedEntryPolicy(pin))
  if (pin.network !== Network.MAINNET) return pinned
  const tuples = pinned.deployment.bridges.map(({ tuple }) => overlayMainnet(tuple)) as [
    OxideEnvTuple,
    ...OxideEnvTuple[],
  ]
  const deployment = deploymentOfTuples(tuples)
  const index = pinned.deployment.bridges.indexOf(pinned.pinned)
  return { ...pinned, deployment, pinned: deployment.bridges[index]! }
}

export function manifestRetiredRollupSources(
  manifest: unknown,
  pin: OxideManifestPin,
): OxideEnvTuple[] {
  const { tuple: pinned } = extractPinnedOxideEnvTuple(manifest, pin, pinnedEntryPolicy(pin))
  return retiredRollupSources(manifest, pinned)
}

export function manifestBridges(manifest: unknown): OxideEnvTuple[] {
  return oxideManifestEntries(manifest).flatMap((entry) => {
    try {
      return [parseDeployment(entry).tuple]
    } catch {
      return []
    }
  })
}

export async function loadOxideManifestTuple(opts: LoadOxideManifestOpts): Promise<OxideEnvTuple> {
  return manifestTuple(await fetchOxideManifest(opts.manifestUrl, opts), opts)
}

export async function loadOxideDeployment(
  opts: LoadOxideManifestOpts,
): Promise<PinnedOxideDeployment> {
  return manifestDeployment(await fetchOxideManifest(opts.manifestUrl, opts), opts)
}
