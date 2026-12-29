/**
 * The ClaimFPC of a deployment: its config, which holds the contracts it binds and its rails with every number of their
 * terms, and its address, which commits to the config. The L1 deployer funds that address and the L2 deployer deploys
 * it, so both derive it here. Nothing in the config can change after the deploy: a different number is a different FPC.
 *
 * Review the terms before a deploy, and check the AZTEC amounts against the AZTEC price. An allowance pays a batch's
 * L2 max fee and the max cost of each relay the batch requests: the relay's gas at its price per gas, plus its two
 * tips. A rail's caps bound that price and those tips.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import {
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import { nameRegistryDomain } from "@obsidion/l1-contracts/name_registry.js"
import { DEPLOY_AND_SWEEP_SELECTOR } from "@obsidion/l1-contracts/sipa_factory.js"
import { PORTAL_CONSTANT_SECRET } from "@oxide/oxide-lib/oxide_constants.gen.js"
import { domainSeparator, numberToHex, type Address, type Hex } from "viem"

import {
  claimFpcConfigHash,
  parseClaimFpcConfig,
  type ClaimFpcConfigJson,
  type ClaimFpcRail,
} from "./claimFpcConfig.js"
import { gateSelector } from "./claimSponsoredCall.js"
import { RAIL_MIGRATION, RAIL_REGISTERED, RAIL_REGISTRATION, RAIL_VOUCHER } from "./rails.js"

/** One AZTEC in base units. */
const AZTEC = 10n ** 18n
/** One day in seconds. */
const DAY = 86_400n

/** The most a relay request pays per L1 gas, base fee and priority fee together: 0.001 AZTEC. */
const MAX_AZTEC_PER_GAS = AZTEC / 1_000n
/** The most a relay request pays per L1 gas on top of the base fee: 0.0002 AZTEC. */
const MAX_PRIORITY_AZTEC_PER_GAS = AZTEC / 5_000n

/** The longest a relay request stays runnable, in seconds: the ledger's own bound. */
const MAX_RELAY_LIFETIME = DAY

/** The most a sign-up spends per refill period, on L2 fees and the sweep of its deposit. High enough
 *  that a new user, whose deposit is already sent, seldom waits for cheaper L1 gas. */
const REGISTRATION_ALLOWANCE = 2_000n * AZTEC
/** The seconds after which a sign-up's allowance refills. */
const REGISTRATION_REFILL_PERIOD = 30n * DAY
/** The most a sign-up's relay request pays its relayer on top of the gas. Each tip takes a new paid sign-up. */
const REGISTRATION_MAX_RELAY_TIP = 100n * AZTEC
/** The most a sign-up's relay request pays the prover of its checkpoint. */
const REGISTRATION_MAX_LATENCY_TIP = 0n
/** The seconds a sign-up's relay request stays runnable. Long enough to wait out a rise in L1 gas, because the cost of
 *  a request that expires never returns to the sign-up's allowance. Under a day, because one whose deposit was taken
 *  back never runs, and holds its AZTEC until it can be refunded. */
const REGISTRATION_MAX_RELAY_LIFETIME = 6n * 3_600n
/** The relay balance that sign-ups leave to the other rails. It covers one upgrade's whole allowance and several days
 *  of the other users' requests, the time a person has to send the refunds or a top-up. */
const REGISTRATION_MIN_RELAY_BALANCE = 30_000n * AZTEC
/** The most L2 fee one batch of a sign-up pays. */
const REGISTRATION_MAX_L2_FEE = 150n * AZTEC

/** The most a registered user spends per refill period, on L2 fees, relays and gifted vouchers. */
const REGISTERED_ALLOWANCE = 500n * AZTEC
/** The seconds after which a registered user's allowance refills. */
const REGISTERED_REFILL_PERIOD = DAY
/** The most a registered user's relay request pays its relayer on top of the gas. */
const REGISTERED_MAX_RELAY_TIP = 250n * AZTEC
/** The most a registered user's relay request pays its checkpoint's prover, to withdraw faster. */
const REGISTERED_MAX_LATENCY_TIP = 400n * AZTEC

/** What a voucher costs its gifter's allowance, and the most its one batch spends. */
const VOUCHER_ALLOWANCE = 250n * AZTEC
/** A voucher never refills: the contract gifts only onto such a rail. */
const VOUCHER_REFILL_PERIOD = 0n
/** The most a voucher's relay request pays its relayer on top of the gas. */
const VOUCHER_MAX_RELAY_TIP = 250n * AZTEC
/** The most a voucher's relay request pays the prover of its checkpoint. */
const VOUCHER_MAX_LATENCY_TIP = 0n

/** The most an account of the previous generation spends per refill period on its upgrade. */
const MIGRATION_ALLOWANCE = 12_000n * AZTEC
/** The seconds after which an upgrading account's allowance refills. */
const MIGRATION_REFILL_PERIOD = 7n * DAY
/** The most an upgrade's relay request pays its relayer on top of the gas. */
const MIGRATION_MAX_RELAY_TIP = 1_000n * AZTEC
/** The most an upgrade's relay request pays the prover of its checkpoint. */
const MIGRATION_MAX_LATENCY_TIP = 0n

/** A rail before its place in the config gives it an id. */
export type ClaimFpcRailSpec = Omit<ClaimFpcRail, "railId">

/** The deployment's rails, in the order of the `rail_id` that clients resolve by name. */
export function claimFpcRails(registrationSIPAFactory: Address): ClaimFpcRailSpec[] {
  return [
    {
      name: RAIL_REGISTRATION,
      gate: "nameClaim",
      // The gate admits a user before they paid, and a relayer keeps its tip. Only the sweep of a paid sign-up
      // earns one here. A sweep that never runs holds its max cost until its refund, so sign-ups can use the relay
      // balance only down to a floor.
      relay: { target: registrationSIPAFactory, selector: DEPLOY_AND_SWEEP_SELECTOR },
      allowance: REGISTRATION_ALLOWANCE,
      refillPeriod: REGISTRATION_REFILL_PERIOD,
      maxAztecPerGas: MAX_AZTEC_PER_GAS,
      maxPriorityAztecPerGas: MAX_PRIORITY_AZTEC_PER_GAS,
      maxRelayTip: REGISTRATION_MAX_RELAY_TIP,
      maxLatencyTip: REGISTRATION_MAX_LATENCY_TIP,
      maxRelayLifetime: REGISTRATION_MAX_RELAY_LIFETIME,
      minRelayBalance: REGISTRATION_MIN_RELAY_BALANCE,
      maxL2Fee: REGISTRATION_MAX_L2_FEE,
    },
    {
      name: RAIL_REGISTERED,
      gate: "registration",
      allowance: REGISTERED_ALLOWANCE,
      refillPeriod: REGISTERED_REFILL_PERIOD,
      maxAztecPerGas: MAX_AZTEC_PER_GAS,
      maxPriorityAztecPerGas: MAX_PRIORITY_AZTEC_PER_GAS,
      maxRelayTip: REGISTERED_MAX_RELAY_TIP,
      maxLatencyTip: REGISTERED_MAX_LATENCY_TIP,
      maxRelayLifetime: MAX_RELAY_LIFETIME,
      minRelayBalance: 0n,
      maxL2Fee: REGISTERED_ALLOWANCE,
    },
    // No gate admits a subscriber here: a note arrives only by `gift_voucher`.
    {
      name: RAIL_VOUCHER,
      gate: "none",
      allowance: VOUCHER_ALLOWANCE,
      refillPeriod: VOUCHER_REFILL_PERIOD,
      maxAztecPerGas: MAX_AZTEC_PER_GAS,
      maxPriorityAztecPerGas: MAX_PRIORITY_AZTEC_PER_GAS,
      maxRelayTip: VOUCHER_MAX_RELAY_TIP,
      maxLatencyTip: VOUCHER_MAX_LATENCY_TIP,
      maxRelayLifetime: MAX_RELAY_LIFETIME,
      minRelayBalance: 0n,
      maxL2Fee: VOUCHER_ALLOWANCE,
    },
    {
      name: RAIL_MIGRATION,
      gate: "migration",
      allowance: MIGRATION_ALLOWANCE,
      refillPeriod: MIGRATION_REFILL_PERIOD,
      maxAztecPerGas: MAX_AZTEC_PER_GAS,
      maxPriorityAztecPerGas: MAX_PRIORITY_AZTEC_PER_GAS,
      maxRelayTip: MIGRATION_MAX_RELAY_TIP,
      maxLatencyTip: MIGRATION_MAX_LATENCY_TIP,
      maxRelayLifetime: MAX_RELAY_LIFETIME,
      minRelayBalance: 0n,
      maxL2Fee: MIGRATION_ALLOWANCE,
    },
  ]
}

/** What a ClaimFPC binds of the deployment it serves. */
export interface ClaimFpcDeployment {
  /** The L1 chain. It is part of the registry's EIP-712 domain. */
  chainId: number
  nameRegistry: Address
  accountFactory: Address
  /** What the factory's accounts are clones of. */
  accountImplementation: Address
  namePortal: Address
  registrationSIPAFactory: Address
  /** The L2 address of the RelayLedger. */
  relayLedger: Hex
  /** The uncompressed key (0x04 || x || y) of the registry's domain owner. */
  domainOwnerPubKey: Hex
  /** The L2 address that the NamePortal's messages name. */
  namePortalRecipient: Hex
  /** The latest NameClaim deadline the migration gate accepts, as an L1 timestamp. */
  migrationClaimDeadline: bigint
}

/** The config of the ClaimFPC of `deployment`, as the deployment publishes it. */
export async function buildClaimFpcConfig(
  artifact: ContractArtifact,
  deployment: ClaimFpcDeployment,
  rails: ClaimFpcRailSpec[] = claimFpcRails(deployment.registrationSIPAFactory),
): Promise<ClaimFpcConfigJson> {
  const config: ClaimFpcConfigJson = {
    domainOwnerPubKey: deployment.domainOwnerPubKey,
    registryDomainSeparator: domainSeparator({
      domain: nameRegistryDomain(deployment.chainId, deployment.nameRegistry),
    }),
    accountFactory: deployment.accountFactory,
    accountImplementation: deployment.accountImplementation,
    namePortal: deployment.namePortal,
    namePortalRecipient: deployment.namePortalRecipient,
    migrationClaimDeadline: deployment.migrationClaimDeadline.toString(),
    relayLedger: deployment.relayLedger,
    // Every fee juice deposit for the FPC names this constant's hash.
    claimSecret: numberToHex(PORTAL_CONSTANT_SECRET, { size: 32 }),
    rails: await Promise.all(
      rails.map(async ({ name, gate, relay, ...terms }) => ({
        name,
        gate,
        gateSelector: (await gateSelector(artifact, gate)).toString() as Hex,
        ...(relay ? { relay } : {}),
        allowance: terms.allowance.toString(),
        refillPeriod: terms.refillPeriod.toString(),
        maxAztecPerGas: terms.maxAztecPerGas.toString(),
        maxPriorityAztecPerGas: terms.maxPriorityAztecPerGas.toString(),
        maxRelayTip: terms.maxRelayTip.toString(),
        maxLatencyTip: terms.maxLatencyTip.toString(),
        maxRelayLifetime: terms.maxRelayLifetime.toString(),
        minRelayBalance: terms.minRelayBalance.toString(),
        maxL2Fee: terms.maxL2Fee.toString(),
      })),
    ),
  }
  // Clients read this JSON, so one that the sdk refuses would sponsor no one.
  parseClaimFpcConfig(config)
  return config
}

/** A deployment's ClaimFPC before anything deploys it. */
export interface PlannedClaimFpc {
  /** What the deployment publishes of it. */
  config: ClaimFpcConfigJson
  configHash: Fr
  /** Its address commits to the class, the config and the salt. */
  instance: ContractInstanceWithAddress
}

/** The ClaimFPC of `deployment` under `salt`. */
export async function planClaimFpc(
  artifact: ContractArtifact,
  deployment: ClaimFpcDeployment,
  salt: Fr,
): Promise<PlannedClaimFpc> {
  const config = await buildClaimFpcConfig(artifact, deployment)
  const configHash = await claimFpcConfigHash(artifact, parseClaimFpcConfig(config).config)
  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    salt,
    immutablesHash: configHash,
  })
  return { config, configHash, instance }
}
