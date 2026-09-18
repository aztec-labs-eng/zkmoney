/**
 * SIPA intent builders — the wallet-side wrappers over the vendored intent codec.
 *
 * Every SIPA commits to one word, `intentHash = keccak256(intentData)`, and its CREATE2
 * address commits to `(implementation, intentHash, recoveryCommitment, rollupVersion,
 * resweepable)` where the implementation IS the intent type (a `DepositSIPA` /
 * `RegistrationSIPA` clone). `intentData` and any `proofs` are revealed at sweep.
 *
 * A relayer never learns what a SIPA is: it executes the deploy-and-sweep as an ordinary L1
 * operation the broadcast publishes. A deposit rides `broadcast_sipa`, which delivers the
 * recipient's discovery `SIPANote` alongside the operation; a registration has no recipient
 * note and its bundle is larger than that entrypoint's fixed calldata array, so it rides the
 * tiered `broadcast_l1_operation_*` instead.
 */

import type { ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import type { AztecAddress } from "@aztec/aztec.js/addresses"
import type { Fr } from "@aztec/aztec.js/fields"
import {
  buildSipaDeployAndSweepOperation,
  buildSipaSweepOperation,
  depositPayoutTokenFor,
  encodeDepositIntentData,
  encodeRegistrationIntentData,
  encodeRegistrationProofs,
  readSIPAImplementation,
  SipaIntent as OxideSipaIntent,
  type SipaDeployArgs,
  type DomainAuthArg,
  type R1InstallArg,
  type RegistrationIntent,
  type SignedTermsArg,
} from "@oxide/l1-contracts"
import {
  broadcastL1Operation,
  broadcastSipa,
} from "@oxide/oxide-client/broadcaster_calls.js"
import {
  L1OperationCondition,
  type BroadcastL1Operation,
} from "@oxide/oxide-lib/l1_operation_calldata.js"
import { EthAddress } from "@aztec/foundation/eth-address"
import { encodeAbiParameters, keccak256, toHex, type Address, type Hex, type PublicClient } from "viem"
import type { SIPABroadcasterContract } from "@obsidion/contracts"

/**
 * An unset pointer reads as the zero address rather than reverting. Deriving over it yields an
 * address whose clone can never run code, so a deposit sent there is unreachable — and a fee read
 * against it would quote zero, which reads as "everything is sweepable". Fail closed instead.
 *
 * The reads themselves come from `@oxide/l1-contracts` rather than a local ABI: the pointers are
 * keyed on the pool and the intent, and a hand-kept copy of that key is exactly what goes silently wrong when
 * oxide re-keys them.
 */
function requireBlessedImplementation(
  implementation: Address,
  family: string,
  depositPool: Address,
): Address {
  if (/^0x0+$/i.test(implementation)) {
    throw new Error(`SIPAFactory has no ${family} implementation blessed for pool ${depositPool}`)
  }
  return implementation
}

/** The deposit implementation `depositPool` is served by (`SIPAFactory.implementationFor`). */
export async function readDepositSIPAImplementation(
  publicClient: PublicClient,
  sipaFactory: Address,
  depositPool: Address,
): Promise<Address> {
  const implementation = await readSIPAImplementation(
    publicClient,
    sipaFactory,
    depositPool,
    OxideSipaIntent.Deposit,
  )
  return requireBlessedImplementation(implementation, "deposit", depositPool)
}

/** The registration implementation `depositPool` is served by. */
export async function readRegistrationSIPAImplementation(
  publicClient: PublicClient,
  sipaFactory: Address,
  depositPool: Address,
): Promise<Address> {
  const implementation = await readSIPAImplementation(
    publicClient,
    sipaFactory,
    depositPool,
    OxideSipaIntent.Registration,
  )
  return requireBlessedImplementation(implementation, "registration", depositPool)
}

/** A built intent: what a SIPA commits to plus what the sweep reveals. */
export interface SipaIntent {
  /** The intent-type implementation each SIPA clones (`DepositSIPA` / `RegistrationSIPA`). */
  implementation: Address
  /** `keccak256(intentData)` — the single committed word, baked into the clone. */
  intentHash: Hex
  /** The abi-encoded intent record, re-hashed against `intentHash` at sweep. */
  intentData: Hex
  /** Non-committed data the intent's `_execute` consumes; `0x` for a deposit. */
  proofs: Hex
}

/**
 * The deposit intent: forward the whole balance to an L2 recipient, no fee, no side effect.
 * `implementation` is the pool's `SIPAFactory.implementationFor`.
 */
export function buildDepositIntent(params: {
  implementation: Address
  recipientCommitment: Hex
}): SipaIntent {
  const intentData = encodeDepositIntentData(params.recipientCommitment)
  return {
    implementation: params.implementation,
    intentHash: keccak256(intentData),
    intentData,
    proofs: "0x",
  }
}

/**
 * The registration intent: register the identity record, fee to the beneficiary, remainder to the
 * owner. `implementation` is the pool's `SIPAFactory.implementationFor`.
 */
export function buildRegistrationIntent(params: {
  implementation: Address
  intent: RegistrationIntent
  /** The account's ERC-1271 signature over `accountPersonalSignHash(owner, chainId, consentDigest)`. */
  consentSig: Hex
  /** The account's bootstrap key, which the controller recovers the consent signature against. */
  bootstrap: Address
  domainAuth: DomainAuthArg
  signedTerms: SignedTermsArg
  r1Install: R1InstallArg
}): SipaIntent {
  const intentData = encodeRegistrationIntentData(params.intent)
  const proofs = encodeRegistrationProofs({
    consentSig: params.consentSig,
    bootstrap: params.bootstrap,
    domainAuth: params.domainAuth,
    signedTerms: params.signedTerms,
    r1Install: params.r1Install,
  })
  return {
    implementation: params.implementation,
    intentHash: keccak256(intentData),
    intentData,
    proofs,
  }
}

/**
 * The word a SIPA's address commits to in place of a recovery address: whoever can prove the
 * `(sharedSecretSalt, account)` pair behind it, and sign as that account, can recover the balance.
 * The low byte of the hash is dropped so the commitment fits one L2 Field.
 *
 * MIRROR of `@oxide/resolver-lib/resolution.js`'s `deriveRecoveryCommitment`, which cannot be
 * imported here: its module sits beside `libsecp256k1.ts`, which loads a native secp256k1 addon
 * through `createRequire` at import scope, and this module is bundled by Metro for the mobile app.
 * `sipaRecoveryCommitmentParity.test.ts` fails if the two ever disagree.
 *
 * Owner: whoever lands the upstream ask to move `deriveRecoveryCommitment` into `@oxide/oxide-lib`
 * (no secp256k1 dependency). Delete this and import it directly once that ships.
 */
export function deriveRecoveryCommitment(sharedSecretSalt: Hex, account: Address): Hex {
  const digest = keccak256(
    encodeAbiParameters([{ type: "bytes32" }, { type: "address" }], [sharedSecretSalt, account]),
  )
  return toHex(BigInt(digest) >> 8n, { size: 32 })
}

/** Recombine the note's two big-endian u128 limbs back into the `bytes32` intentHash. */
export function joinIntentHash(hi: bigint, lo: bigint): Hex {
  return toHex((hi << 128n) | lo, { size: 32 })
}

/** The deploy-and-sweep an L1 operation carries, minus the intent it reveals. */
export interface SipaSweepPlan {
  /** The predicted SIPA the sweep drains; `deployArgs` is its CREATE2 preimage. */
  sipa: Address
  /** SIPAFactory the SIPA is deployed through when it has no code yet. */
  sipaFactory: Address
  deployArgs: SipaDeployArgs
  /** The token the SIPA holds. The sweep pays its fee, and any subsidy, out of it. */
  token: Address
  /** L1 chain id — picks the payout token, which is the sent token unless the Pool swaps it first. */
  chainId: bigint
  /** The `OperationExecutor` relayers run through: the address the sweep pays, which forwards it on. */
  operationExecutor: Address
  /** Drives the sweep through `sweepForSubsidy` so it earns the subsidy on top of the fee. */
  depositSubsidyManager?: Address
  /** True once the SIPA has code: a second `deploySIPA` would revert on the create2 collision. */
  deployed?: boolean
}

/**
 * The L1 operation that sweeps `plan.sipa` once it holds tokens.
 *
 * The condition is `Balance`, not `Immediate`: the wallet broadcasts a deposit address before anyone
 * has paid it, so the relayer must wait for the funding it is being asked to sweep. A SIPA that is
 * already funded satisfies it on discovery.
 */
export function buildSipaSweepBroadcastOperation(
  plan: SipaSweepPlan,
  intent: Pick<SipaIntent, "intentData" | "proofs">,
): BroadcastL1Operation {
  const sweep = {
    sipa: plan.sipa,
    sweepArgs: {
      token: plan.token,
      relayer: plan.operationExecutor,
      intentData: intent.intentData,
      proofs: intent.proofs,
    },
    depositSubsidyManager: plan.depositSubsidyManager,
    payoutToken: depositPayoutTokenFor(
      plan.chainId,
      EthAddress.fromString(plan.token),
    ).toString() as Address,
    condition: L1OperationCondition.balance(
      EthAddress.fromString(plan.token),
      EthAddress.fromString(plan.sipa),
    ),
  }
  return plan.deployed
    ? buildSipaSweepOperation(sweep)
    : buildSipaDeployAndSweepOperation({
        ...sweep,
        sipaFactory: plan.sipaFactory,
        deployArgs: plan.deployArgs,
      })
}

/**
 * Publish a deposit SIPA: the recipient's discovery `SIPANote` plus the sweep, in one call. The
 * note is what lets the recipient re-derive the address; the operation is what a relayer executes.
 */
export function buildSipaBroadcast(
  broadcaster: SIPABroadcasterContract,
  params: {
    recipient: AztecAddress
    /** The ECDH shared secret — the note's `shared_secret_salt`. */
    sharedSecretSalt: Fr
    plan: SipaSweepPlan
    intent: Pick<SipaIntent, "intentData" | "proofs">
  },
): ContractFunctionInteraction {
  return broadcastSipa(
    broadcaster as never,
    {
      recipient: params.recipient,
      sharedSecretSalt: params.sharedSecretSalt,
      resweepable: params.plan.deployArgs.resweepable,
      intentHash: params.plan.deployArgs.intentHash,
    },
    buildSipaSweepBroadcastOperation(params.plan, params.intent),
  )
}

/**
 * Publish a registration SIPA's sweep. No `SIPANote`: nobody discovers a registration by note, and
 * the bundle its proofs carry overruns `broadcast_sipa`'s fixed calldata array, so it takes the
 * tiered entrypoint instead.
 */
export function buildRegistrationBroadcast(
  broadcaster: SIPABroadcasterContract,
  plan: SipaSweepPlan,
  intent: Pick<SipaIntent, "intentData" | "proofs">,
): ContractFunctionInteraction {
  return broadcastL1Operation(broadcaster as never, buildSipaSweepBroadcastOperation(plan, intent))
}

/** Re-exported so a caller names the intent/auth shapes the builders take from one import site. */
export type { RegistrationIntent, DomainAuthArg, SipaDeployArgs }
export type { RegistrationProofs, R1InstallArg, K1PointArg } from "@oxide/l1-contracts"
/** Re-exported so an out-of-workspace caller (the web wallet's registration broadcast) can assemble a
 *  registration intent's `proofs` without importing the vendored package directly. */
export { encodeRegistrationProofs } from "@oxide/l1-contracts"
