/**
 * Shared collaborators for ClaimFPC-sponsored (`NO_FROM`) batches — the pieces every sponsored
 * leg needs regardless of the operation it wraps (paylink create/claim, withdraw): the sponsor
 * context shape, FPC registration, the ByClass witness for whitelist matching, and the
 * `authorize_intents` account call that authorizes delegated token spends inside the batch.
 */
import { computeSaltedInitializationHash } from "@aztec/stdlib/contract"
import type { ContractInstancePreimageWithAddress } from "@aztec/stdlib/contract"
import { Contract } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { ContractArtifact, FunctionCall } from "@aztec/stdlib/abi"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  ensureContractRegisteredInPXE,
} from "@obsidion/contracts"

import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { padIntentHashes } from "../feePaymentMethod/sponsoredCall.js"
import {
  KIND_BY_ADDRESS,
  parseClaimFpcPolicyManifest,
  type ClaimFpcPolicy,
  type ClassWitnessInput,
  type NameClaimWitness,
} from "../feePaymentMethod/index.js"

/**
 * First-transaction subscribe context: when present, the sponsored leg rides
 * `subscribe_with_name_claim` instead of `sponsor`, so ONE tx claims the subscription,
 * (optionally) initializes the account, and runs the batched operation.
 */
export interface ClaimSubscribeContext {
  claim: NameClaimWitness
  /**
   * R1 pubkey halves for `entrypoint_setup_intents_only` — the account call becomes the setup
   * variant, initializing the account in the same tx. Omit when the account is already
   * initialized (the account call stays `authorize_intents`).
   */
  setupPubkey?: { x: number[]; y: number[] }
}

/**
 * ClaimFPC sponsorship inputs for the `NO_FROM`, gasless legs. The account-entrypoint
 * (self-paid) methods take none of this; the sponsored methods wrap the SAME TEE-attested op in
 * a ClaimFPC batch instead of paying through the sender's account. Rate limiting is the FPC's
 * own SubscriptionNote (daily refill) — no client-managed state.
 */
export interface ClaimSponsorContext {
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
  policy: ClaimFpcPolicy
  subscribe?: ClaimSubscribeContext
}

const policyCache = new WeakMap<object, Promise<ClaimFpcPolicy>>()

/**
 * The ClaimFPC address plus the integrity-checked policy committed to its registry record, from one
 * read of that record. On a process's first registry read the metadata fetch is what repopulates
 * the stored address, so the address is taken after it — the other way round, a persisted
 * pre-redeploy address pairs with the freshly published root and every sponsored call fails
 * simulation. A warm service serves a consistent pair either way.
 */
export async function loadClaimFpcPolicy(
  contractService: ContractService,
): Promise<{ policy: ClaimFpcPolicy; fpcAddress: AztecAddress | undefined }> {
  const metadata = await contractService.getRegistryContractMetadata(DEFAULT_CONTRACTS.claimFpc)
  const fpcAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.claimFpc)
  const manifest = metadata?.policyManifest
  if (!manifest || typeof manifest !== "object") {
    return { policy: await parseClaimFpcPolicyManifest(manifest), fpcAddress }
  }

  const cached = policyCache.get(manifest)
  if (cached) return { policy: await cached, fpcAddress }

  const policy = parseClaimFpcPolicyManifest(manifest).catch((error) => {
    policyCache.delete(manifest)
    throw error
  })
  policyCache.set(manifest, policy)
  return { policy: await policy, fpcAddress }
}

/** A BY_ADDRESS coverage check on the raw manifest JSON — parse only what gets selected. */
function manifestCoversTargets(manifest: unknown, targets: AztecAddress[]): boolean {
  const entries = (manifest as { entries?: { kind: number; target: string }[] } | undefined)
    ?.entries
  if (!Array.isArray(entries)) return false
  return targets.every((target) =>
    entries.some(
      (e) => e.kind === KIND_BY_ADDRESS && e.target.toLowerCase() === target.toString().toLowerCase(),
    ),
  )
}

/**
 * The ClaimFPC whose policy covers every given BY_ADDRESS target — the current instance when it
 * does (the common case), else the first covering retired generation (an oxide portal roll leaves
 * the displaced FPC live and sponsoring its own generation's token/broadcaster). Falls back to
 * current when nothing covers, so the proof builder throws its precise per-call error.
 * ponytail: recompile between generations invalidates retired policies; redeploy everything.
 */
export async function loadClaimFpcPolicyForTargets(
  contractService: ContractService,
  targets: AztecAddress[],
): Promise<{ policy: ClaimFpcPolicy; fpcAddress: AztecAddress | undefined }> {
  const current = await loadClaimFpcPolicy(contractService)
  if (targets.length === 0) return current

  const metadata = await contractService.getRegistryContractMetadata(DEFAULT_CONTRACTS.claimFpc)
  const currentCovers = manifestCoversTargets(metadata?.policyManifest, targets)
  if (currentCovers) return current

  const retired = Array.isArray(metadata?.retired)
    ? (metadata.retired as { address: string; policyManifest: unknown }[])
    : []
  for (const generation of retired) {
    if (generation.address.toLowerCase() === current.fpcAddress?.toString().toLowerCase()) continue
    if (!manifestCoversTargets(generation.policyManifest, targets)) continue
    return {
      policy: await parseClaimFpcPolicyManifest(generation.policyManifest),
      fpcAddress: AztecAddress.fromStringUnsafe(generation.address),
    }
  }
  return current
}

/** Register the on-chain ClaimFPC instance in this PXE; returns the artifact for call building. */
export async function registerSponsorFpc(
  wallet: ObsidionWallet,
  sponsor: ClaimSponsorContext,
): Promise<ContractArtifact> {
  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, sponsor.fpcAddress, () =>
    Promise.resolve(sponsor.fpcArtifact),
  )
  return sponsor.fpcArtifact
}

/** ByClass whitelist witness proving a call target derives from the whitelisted class. */
export async function contractClassWitness(
  instance: ContractInstancePreimageWithAddress,
): Promise<ClassWitnessInput> {
  return {
    classId: instance.originalContractClassId,
    saltedInitializationHash: await computeSaltedInitializationHash(instance),
    publicKeys: instance.publicKeys.toNoirStruct(),
  }
}

/**
 * The account call riding a sponsored batch: `authorize_intents` normally, or the
 * `entrypoint_setup_intents_only` setup variant when `setupPubkey` is given — same
 * intents-only signature hash either way, so the user's single assertion covers both.
 */
export async function buildAccountBatchCall(
  wallet: ObsidionWallet,
  contractService: ContractService,
  user: AztecAddress,
  intentHashes: Fr[],
  setupPubkey?: { x: number[]; y: number[] },
): Promise<{ call: FunctionCall; classWitness: ClassWitnessInput }> {
  const accountArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.obsidionAccountAlpha,
  )
  const methods = Contract.at(user, accountArtifact, wallet).methods
  const interaction = setupPubkey
    ? methods.entrypoint_setup_intents_only!(
        padIntentHashes(intentHashes),
        setupPubkey.x,
        setupPubkey.y,
      )
    : methods.authorize_intents!(padIntentHashes(intentHashes))
  const call = (await interaction.request()).calls[0]!
  const instance = await wallet.pxe.getContractInstance(user)
  if (!instance) throw new Error("user account instance not registered in PXE")
  return { call, classWitness: await contractClassWitness(instance) }
}

/**
 * Whether `user` already holds a subscription in THIS ClaimFPC instance — the only correct input to
 * the `subscribe_with_name_claim` vs `sponsor` choice. Subscription notes live in the deployed
 * contract's storage, so a redeployed FPC answers false for every account that subscribed to the
 * previous one, and any local "already subscribed" flag is wrong the moment the address moves.
 *
 * A utility (unconstrained) call: no transaction, no fee. Callers should memoize per
 * (user, fpcAddress) rather than asking once per transaction.
 */
export async function hasClaimFpcSubscription(
  wallet: ObsidionWallet,
  fpcAddress: AztecAddress,
  fpcArtifact: ContractArtifact,
  user: AztecAddress,
): Promise<boolean> {
  const contract = Contract.at(fpcAddress, fpcArtifact, wallet)
  // `from: user` scopes the utility's note view to the subscription's owner; without it PXE reads
  // an empty set and every account looks unsubscribed.
  const sim = await contract.methods.has_subscription!(user).simulate({ from: user })
  return Boolean(sim.result)
}

/** Chain binding fields for authwit intent hashes. */
export async function chainInfoFields(
  wallet: ObsidionWallet,
): Promise<{ chainId: Fr; version: Fr }> {
  const info = await wallet.node.getNodeInfo()
  return { chainId: new Fr(info.l1ChainId), version: new Fr(info.rollupVersion) }
}
