/**
 * The config of a test ClaimFPC: the shipped builder over synthetic L1 constants and the rails a test names. The FPC
 * checks signatures and derivations against its config alone, so no contract has to be at those addresses.
 */
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import { zeroAddress, type Hex } from "viem"
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts"

import {
  parseClaimFpcConfig,
  type ClaimFpcConfigJson,
  type ClaimFpcRail,
  type ClaimFpcRailTerms,
  type ParsedClaimFpcConfig,
} from "../../../src/feePaymentMethod/claimFpc/claimFpcConfig.js"
import { buildClaimFpcConfig } from "../../../src/feePaymentMethod/claimFpc/claimFpcDeployConfig.js"
import { L1_CHAIN_ID } from "../../../src/utils/constants.js"

/** The L1 contracts and the claim signer a ClaimFPC's identity gates check against. */
export interface TestClaimFpcIdentity {
  nameRegistry: Hex
  accountFactory: Hex
  accountImplementation: Hex
  domainOwnerKey: Hex
}

/** What a test FPC binds unless the test deploys its own. */
export const SYNTHETIC_IDENTITY: TestClaimFpcIdentity = {
  nameRegistry: "0x00000000000000000000000000000000000eeee1",
  accountFactory: "0x00000000000000000000000000000000000eeee2",
  accountImplementation: "0x00000000000000000000000000000000000eeee3",
  domainOwnerKey: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
}

/** One AZTEC, in base units. */
export const AZTEC = 10n ** 18n

/** The allowance and relay caps a test rail has unless its spec says otherwise. */
export const TEST_RAIL_TERMS: ClaimFpcRailTerms = {
  allowance: 500n * AZTEC,
  refillPeriod: 86400n,
  maxAztecPerGas: AZTEC / 1000n,
  maxPriorityAztecPerGas: AZTEC / 5000n,
  maxRelayTip: 50n * AZTEC,
  maxLatencyTip: 300n * AZTEC,
  maxRelayLifetime: 86400n,
}

/** The rail names the shipped deployment has. */
export const TEST_RAIL_REGISTRATION = "registration"
export const TEST_RAIL_REGISTRATION_SWEEP = "registrationSweep"
export const TEST_RAIL_REGISTERED = "registered"
export const TEST_RAIL_VOUCHER = "voucher"
export const TEST_RAIL_MIGRATION = "migration"

/** One rail of a test deployment, with the terms that differ from `TEST_RAIL_TERMS`. */
export type TestRailSpec = Pick<ClaimFpcRail, "name" | "gate" | "relay"> &
  Partial<ClaimFpcRailTerms>

/** A rail a NameClaim admits to, which sponsors any call and relays any L1 call. */
export const openRailSpec = (over: Partial<TestRailSpec> = {}): TestRailSpec => ({
  name: TEST_RAIL_REGISTERED,
  gate: "nameClaim",
  ...over,
})

/**
 * The anvil EOA the test configs name as the NamePortal: a gate checks who sent the message, and an EOA can send it on
 * a test chain. Index 5 keeps it clear of the deployer at index 0, which the "another sender" cases use.
 */
export function testNamePortalAccount(addressIndex = 5) {
  return mnemonicToAccount(ANVIL_TEST_MNEMONIC, { addressIndex })
}

/**
 * The L2 recipient the test configs' registration gates accept a message for. Every test FPC names it, as every
 * ClaimFPC of one rollup names one recipient, and none of them is deployed at it.
 */
export const TEST_NAME_PORTAL_RECIPIENT = AztecAddress.fromBigIntUnsafe(0x9a7e0fc1a1n)

/** The deadline the test configs take as the migration cutoff. */
export const TEST_MIGRATION_CLAIM_DEADLINE = 1794082763n

/** The ledger of a test FPC that relays nothing. No contract is at it. */
const NO_RELAY_LEDGER = AztecAddress.fromBigIntUnsafe(0x1ed9e7n)

export interface TestClaimFpcOptions {
  /** The ledger the rails' relays go to. Unset, the FPC can relay nothing. */
  relayLedger?: AztecAddress
  /** The newest NameClaim deadline the migration gate admits. */
  migrationClaimDeadline?: bigint
  /** The only L1 sender a registration gate accepts; defaults to `testNamePortalAccount()`. */
  namePortalAddress?: Hex
  identity?: TestClaimFpcIdentity
}

/** The config of a test FPC with `rails`, whose order is the `rail_id`, as a deployment publishes it. */
export async function testClaimFpcConfigJson(
  rails: TestRailSpec[],
  opts: TestClaimFpcOptions = {},
): Promise<ClaimFpcConfigJson> {
  const { domainOwnerKey, ...contracts } = opts.identity ?? SYNTHETIC_IDENTITY
  return buildClaimFpcConfig(
    await getClaimFPCArtifact(),
    {
      ...contracts,
      chainId: L1_CHAIN_ID.LOCAL,
      namePortal: opts.namePortalAddress ?? testNamePortalAccount().address,
      // Only the shipped rails name it.
      registrationSIPAFactory: zeroAddress,
      relayLedger: (opts.relayLedger ?? NO_RELAY_LEDGER).toString() as Hex,
      domainOwnerPubKey: privateKeyToAccount(domainOwnerKey).publicKey,
      namePortalRecipient: TEST_NAME_PORTAL_RECIPIENT.toString() as Hex,
      migrationClaimDeadline: opts.migrationClaimDeadline ?? TEST_MIGRATION_CLAIM_DEADLINE,
    },
    rails.map((rail) => ({ ...TEST_RAIL_TERMS, ...rail })),
  )
}

/** {@link testClaimFpcConfigJson} as the sdk reads it. */
export async function makeTestClaimFpcConfig(
  rails: TestRailSpec[],
  opts?: TestClaimFpcOptions,
): Promise<ParsedClaimFpcConfig> {
  return parseClaimFpcConfig(await testClaimFpcConfigJson(rails, opts))
}

export async function getClaimFPCArtifact(): Promise<ContractArtifact> {
  const artifactJson = await import(
    "../../../../contracts/src/artifacts/target/claim_fpc/claim_fpc-ClaimFPC.json",
    { with: { type: "json" } }
  )
  return loadContractArtifact(artifactJson.default as unknown as NoirCompiledContract)
}
