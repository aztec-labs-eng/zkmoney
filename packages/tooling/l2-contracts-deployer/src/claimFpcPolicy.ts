/**
 * The policy of each ClaimFPC rail: the leaves its batches may match, and the checks a rail passes
 * before it is configured. A configured rail is immutable, so a wrong leaf costs a new ClaimFPC.
 *
 * Every rail holds `BY_ANY` and the FPC's relay forwarders. `BY_ANY` matches no call into the FPC
 * or its relay ledger, so a batch requests a relay only through a forwarder, which charges the
 * user's allowance. A `RELAY` leaf names one L1 function a forwarder may request, and the most gas
 * the request may set. The FPC checks nothing else of the L1 call.
 */
import { MULTI_CALL_3_ADDRESS } from "@aztec-labs/ethereum/contracts"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { MAINNET_ENTRY_POINT, Network } from "@obsidion/core/constants"
import { requireNonZeroL2Address } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  AddPasskeySIPAFactoryAbi,
  DepositSIPAFactoryAbi,
  EntryPointAbi,
  FPCFunderFeePoolAbi,
  RegistrationSIPAFactoryAbi,
  RelayFunderFeePoolAbi,
} from "@obsidion/l1-contracts/artifacts.js"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import {
  CLAIM_FPC_GIFT_FUNCTION,
  CLAIM_FPC_POLICY_LEAVES,
  KIND_BY_ADDRESS,
  KIND_BY_SELF,
  KIND_RELAY,
  OXIDE_WITHDRAW_SELECTOR,
  RELAY_LEDGER_CREDIT_FUNCTION,
  buildClaimFpcPolicy,
  byAddressEntry,
  byAnyEntry,
  bySelfEntry,
  relayEntry,
  relayForwarderEntries,
  type ClaimFpcGateKind,
  type ClaimFpcPolicy,
  type ClaimFpcRailTerms,
  type ClaimFpcWhitelistEntry,
} from "@obsidion/sdk"
import {
  hexToNumber,
  isAddressEqual,
  multicall3Abi,
  parseAbi,
  toFunctionSelector,
  type Abi,
  type AbiFunction,
  type Address,
} from "viem"

/** The refunds of a frozen v5 `OxidePortal`, as `IV5OxidePortal.sol` declares them. */
const FROZEN_V5_PORTAL_REFUNDS_ABI = parseAbi([
  "struct RefundFrozenNotesArgs { address executor; bytes userPayload; bytes relayerPayload; uint256 amount; bytes32[] nullifiers; bytes proof; bytes teeSignature; }",
  "struct RefundFrozenDepositArgs { address executor; bytes userPayload; bytes relayerPayload; uint256 amount; bytes32 siloedNullifier; bytes proof; bytes teeSignature; }",
  "struct RefundUnprocessedDepositArgs { address executor; bytes userPayload; bytes relayerPayload; uint256 amount; bytes32 siloedNullifier; bytes32 messageHash; uint256 messageLeafIndex; bytes32[] inboxSiblingPath; bytes proof; bytes teeSignature; }",
  "function refundFrozenNotes(RefundFrozenNotesArgs _args)",
  "function refundFrozenDeposit(RefundFrozenDepositArgs _args)",
  "function refundUnprocessedDeposit(RefundUnprocessedDepositArgs _args)",
])

/** The `project` of a manifest feature that migrates funds out of a frozen portal. */
const MIGRATION_PROJECT = "migration"

/** The tuple fields that each name one L1 contract a rail relays to. */
type RelayTargetField =
  | "registrationSIPAFactory"
  | "depositSIPAFactory"
  | "addPasskeySIPAFactory"
  | "entryPoint"
  | "oxideWithdrawer"
  | "relayFunder"

/** The manifest fields the rails' leaves are built from. */
export interface ClaimFpcPolicyTuple
  extends Pick<OxideEnvTuple, RelayTargetField | "relayLedger" | "features"> {
  /**
   * The manifest's `fees.fpcFunderFeePool`. The tuple's `fpcFunder` is a bridge's own funder, which
   * has no `depositAsFeeJuice`.
   */
  fpcFunderFeePool?: unknown
}

/** The L1 contracts the rails relay to. */
export interface ClaimFpcRelayTargets extends Record<RelayTargetField, Address> {
  /** The `FPCFunderFeePool`, which bridges the FeePool's AZTEC to the ClaimFPC as fee juice. */
  fpcFunderFeePool: Address
  /** The frozen portal of each migration feature. */
  migrationSourcePortals: Address[]
}

/** What the rails' leaves name on one deployment. */
export interface ClaimFpcPolicySurface {
  claimFpcArtifact: ContractArtifact
  relayLedgerArtifact: ContractArtifact
  /** aztec-relay's ledger, which holds the FPC's relay balance. This package never deploys it. */
  relayLedger: AztecAddress
  l1: ClaimFpcRelayTargets
}

/** One rail: the gate that admits a user, what they spend, and the leaves only this rail holds. */
export interface ClaimFpcRailSpec extends ClaimFpcRailTerms {
  name: string
  gate: ClaimFpcGateKind
  leaves: (
    surface: ClaimFpcPolicySurface,
  ) => ClaimFpcWhitelistEntry[] | Promise<ClaimFpcWhitelistEntry[]>
}

/** The error for a manifest field that a leaf names and the manifest lacks. */
function unusableManifestField(field: string, value: unknown): Error {
  return new Error(
    `oxide manifest carries no usable ${field}, which a ClaimFPC rail names ` +
      `(got ${JSON.stringify(value)})`,
  )
}

/** The nonzero L1 address of the manifest field `field`. A mixed-case one carries a checksum. */
function manifestL1Address(value: unknown, field: string): Address {
  if (
    typeof value !== "string" ||
    !/^0x[0-9a-fA-F]{40}$/.test(value) ||
    !EthAddress.isAddress(value) ||
    EthAddress.fromString(value).isZero()
  ) {
    throw unusableManifestField(field, value)
  }
  return value as Address
}

/** The manifest's relay ledger: a nonzero L2 address. */
function manifestRelayLedger(value: unknown): AztecAddress {
  try {
    return AztecAddress.fromStringUnsafe(requireNonZeroL2Address(value, "relayLedger"))
  } catch {
    throw unusableManifestField("relayLedger", value)
  }
}

/** The frozen portal each migration feature refunds from, once each. */
function migrationSourcePortals(tuple: ClaimFpcPolicyTuple): Address[] {
  const portals: Address[] = []
  for (const feature of tuple.features ?? []) {
    if (feature.project !== MIGRATION_PROJECT) continue
    const portal = manifestL1Address(
      feature.variables.sourcePortal,
      `features.${feature.id}.variables.sourcePortal`,
    )
    if (!portals.some((known) => isAddressEqual(known, portal))) portals.push(portal)
  }
  return portals
}

/**
 * Reads what the rails' leaves name from the manifest's fields, and refuses a manifest that lacks
 * one. On mainnet the wallet sends user operations to `MAINNET_ENTRY_POINT` whatever the manifest
 * says, so a manifest that names another EntryPoint is refused: its `handleOps` leaf would match
 * nothing.
 */
export function resolveClaimFpcPolicySurface(
  tuple: ClaimFpcPolicyTuple,
  network: Network,
  artifacts: { claimFpc: ContractArtifact; relayLedger: ContractArtifact },
): ClaimFpcPolicySurface {
  const target = (field: RelayTargetField) => manifestL1Address(tuple[field], field)
  const entryPoint = target("entryPoint")
  if (network === Network.MAINNET && !isAddressEqual(entryPoint, MAINNET_ENTRY_POINT)) {
    throw new Error(
      `oxide manifest names EntryPoint ${entryPoint}, but the wallet sends user operations to ` +
        `${MAINNET_ENTRY_POINT} on mainnet`,
    )
  }
  return {
    claimFpcArtifact: artifacts.claimFpc,
    relayLedgerArtifact: artifacts.relayLedger,
    relayLedger: manifestRelayLedger(tuple.relayLedger),
    l1: {
      registrationSIPAFactory: target("registrationSIPAFactory"),
      depositSIPAFactory: target("depositSIPAFactory"),
      addPasskeySIPAFactory: target("addPasskeySIPAFactory"),
      entryPoint,
      oxideWithdrawer: target("oxideWithdrawer"),
      fpcFunderFeePool: manifestL1Address(tuple.fpcFunderFeePool, "fees.fpcFunderFeePool"),
      relayFunder: target("relayFunder"),
      migrationSourcePortals: migrationSourcePortals(tuple),
    },
  }
}

/** The one function `name` that `abi` declares. */
function abiFunction(abi: Abi, name: string): AbiFunction {
  const functions = abi.filter(
    (item): item is AbiFunction => item.type === "function" && item.name === name,
  )
  if (functions.length !== 1) {
    throw new Error(`expected one "${name}" function in the ABI, found ${functions.length}`)
  }
  return functions[0]!
}

/** The `RELAY` leaf of the L1 function `fn` of `target`. */
function relayLeaf(target: Address, fn: AbiFunction, maxGasLimit: bigint): ClaimFpcWhitelistEntry {
  return relayEntry(target, hexToNumber(toFunctionSelector(fn)), maxGasLimit)
}

/** The sign-up's sweep: the registration factory deploys the registration address and sweeps it. */
export function registrationLeaves({ l1 }: ClaimFpcPolicySurface): ClaimFpcWhitelistEntry[] {
  return [
    relayLeaf(
      l1.registrationSIPAFactory,
      abiFunction(RegistrationSIPAFactoryAbi, "deployAndSweep"),
      RELAY_GAS_LIMITS.REGISTRATION_CAP,
    ),
  ]
}

/**
 * What a registered user's batches add: a gifted voucher, a credit of the FPC's relay balance, and
 * the relays of the product's flows. Multicall3's `aggregate3` sweeps the addresses of a factory
 * without `deployAndSweep`.
 */
export async function registeredLeaves(
  surface: ClaimFpcPolicySurface,
): Promise<ClaimFpcWhitelistEntry[]> {
  const { l1 } = surface
  return [
    await bySelfEntry(surface.claimFpcArtifact, CLAIM_FPC_GIFT_FUNCTION),
    await byAddressEntry(
      surface.relayLedger,
      surface.relayLedgerArtifact,
      RELAY_LEDGER_CREDIT_FUNCTION,
    ),
    relayLeaf(
      l1.depositSIPAFactory,
      abiFunction(DepositSIPAFactoryAbi, "deployAndSweep"),
      RELAY_GAS_LIMITS.DEPOSIT_SWEEP_CAP,
    ),
    relayLeaf(
      l1.addPasskeySIPAFactory,
      abiFunction(AddPasskeySIPAFactoryAbi, "deployAndSweep"),
      RELAY_GAS_LIMITS.ADD_PASSKEY_CAP,
    ),
    relayLeaf(
      l1.entryPoint,
      abiFunction(EntryPointAbi, "handleOps"),
      RELAY_GAS_LIMITS.RECORD_UPDATE_CAP,
    ),
    relayEntry(l1.oxideWithdrawer, OXIDE_WITHDRAW_SELECTOR, RELAY_GAS_LIMITS.WITHDRAWAL_CAP),
    relayLeaf(
      MULTI_CALL_3_ADDRESS,
      abiFunction(multicall3Abi, "aggregate3"),
      RELAY_GAS_LIMITS.OLD_FACTORY_SWEEP_CAP,
    ),
    relayLeaf(
      l1.fpcFunderFeePool,
      abiFunction(FPCFunderFeePoolAbi, "depositAsFeeJuice"),
      RELAY_GAS_LIMITS.FPC_FUNDING_CAP,
    ),
    relayLeaf(
      l1.relayFunder,
      abiFunction(RelayFunderFeePoolAbi, "depositAsRelayBalance"),
      RELAY_GAS_LIMITS.RELAY_FUNDING_CAP,
    ),
  ]
}

/** A claimed paylink's exit to L1. */
export function voucherLeaves({ l1 }: ClaimFpcPolicySurface): ClaimFpcWhitelistEntry[] {
  return [relayEntry(l1.oxideWithdrawer, OXIDE_WITHDRAW_SELECTOR, RELAY_GAS_LIMITS.WITHDRAWAL_CAP)]
}

/** An upgrade's account update, and every refund of every frozen portal the deployment migrates. */
export function migrationLeaves({ l1 }: ClaimFpcPolicySurface): ClaimFpcWhitelistEntry[] {
  return [
    relayLeaf(
      l1.entryPoint,
      abiFunction(EntryPointAbi, "handleOps"),
      RELAY_GAS_LIMITS.RECORD_UPDATE_CAP,
    ),
    ...l1.migrationSourcePortals.flatMap((portal) =>
      FROZEN_V5_PORTAL_REFUNDS_ABI.map((refund) =>
        relayLeaf(portal, refund, RELAY_GAS_LIMITS.MIGRATION_CAP),
      ),
    ),
  ]
}

const U64_LIMIT = 1n << 64n
const U128_LIMIT = 1n << 128n

/** Refuses terms the contract's `Rail` cannot hold, and a rail entered by gift that refills. */
function assertRailTerms(spec: ClaimFpcRailSpec): void {
  const u128Terms = {
    allowance: spec.allowance,
    maxAztecPerGas: spec.maxAztecPerGas,
    maxPriorityAztecPerGas: spec.maxPriorityAztecPerGas,
    maxRelayTip: spec.maxRelayTip,
    maxLatencyTip: spec.maxLatencyTip,
  }
  for (const [term, value] of Object.entries(u128Terms)) {
    if (value < 0n || value >= U128_LIMIT) {
      throw new Error(
        `ClaimFPC rail "${spec.name}" has a ${term} that does not fit a u128: ${value}`,
      )
    }
  }
  if (spec.refillPeriod < 0n || spec.refillPeriod >= U64_LIMIT) {
    throw new Error(
      `ClaimFPC rail "${spec.name}" has a refillPeriod that does not fit a u64: ` +
        `${spec.refillPeriod}`,
    )
  }
  // The contract refuses a gift onto a rail that refills, so such a rail would admit no one.
  if (spec.gate === "none" && spec.refillPeriod !== 0n) {
    throw new Error(`ClaimFPC rail "${spec.name}" has no gate, so it must never refill`)
  }
}

/**
 * Refuses a leaf that spends the FPC's funds past a user's allowance, or that no request can match.
 * A call into the FPC is charged only when it returns a `Charge`, which the forwarders and the gift
 * do. A relay requested from the ledger directly costs the FPC's balance and no allowance, so the
 * ledger takes one call by address: the credit, which only adds to a balance.
 */
function assertRailLeaf(
  rail: string,
  entry: ClaimFpcWhitelistEntry,
  allowed: { charged: ClaimFpcWhitelistEntry[]; ledgerCredit: ClaimFpcWhitelistEntry },
): void {
  if (
    entry.kind === KIND_BY_SELF &&
    !allowed.charged.some(({ selector }) => selector.equals(entry.selector))
  ) {
    throw new Error(
      `ClaimFPC rail "${rail}" opens the FPC's function ${entry.selector} to its batches: only ` +
        `the relay forwarders and ${CLAIM_FPC_GIFT_FUNCTION} are charged to the allowance`,
    )
  }
  if (
    entry.kind === KIND_BY_ADDRESS &&
    entry.target.equals(allowed.ledgerCredit.target) &&
    !entry.selector.equals(allowed.ledgerCredit.selector)
  ) {
    throw new Error(
      `ClaimFPC rail "${rail}" opens the relay ledger's function ${entry.selector} to its ` +
        `batches: only ${RELAY_LEDGER_CREDIT_FUNCTION} is open by address, and a batch requests ` +
        `a relay through the FPC's forwarders, which charge the allowance`,
    )
  }
  if (
    entry.kind === KIND_RELAY &&
    (entry.target.isZero() || entry.selector.isZero() || entry.max_gas_limit === 0n)
  ) {
    throw new Error(
      `ClaimFPC rail "${rail}" has a relay leaf with a zero target, selector or gas cap ` +
        `(target ${entry.target}, selector ${entry.selector}, gas cap ${entry.max_gas_limit})`,
    )
  }
}

/** Builds a rail's policy from the leaves every rail holds and the rail's own, and checks both. */
export async function buildClaimFpcRailPolicy(
  spec: ClaimFpcRailSpec,
  surface: ClaimFpcPolicySurface,
): Promise<ClaimFpcPolicy> {
  assertRailTerms(spec)
  const forwarders = await relayForwarderEntries(surface.claimFpcArtifact)
  const entries = [byAnyEntry(), ...forwarders, ...(await spec.leaves(surface))]
  if (entries.length > CLAIM_FPC_POLICY_LEAVES) {
    throw new Error(
      `ClaimFPC rail "${spec.name}" has ${entries.length} leaves, and a rail holds at most ` +
        `${CLAIM_FPC_POLICY_LEAVES}`,
    )
  }
  const allowed = {
    charged: [...forwarders, await bySelfEntry(surface.claimFpcArtifact, CLAIM_FPC_GIFT_FUNCTION)],
    ledgerCredit: await byAddressEntry(
      surface.relayLedger,
      surface.relayLedgerArtifact,
      RELAY_LEDGER_CREDIT_FUNCTION,
    ),
  }
  for (const entry of entries) assertRailLeaf(spec.name, entry, allowed)
  return buildClaimFpcPolicy(entries, surface.relayLedger)
}
