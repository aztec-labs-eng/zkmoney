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

import type { ExecutionPayload } from "@aztec/stdlib/tx"

import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { padIntentHashes } from "../feePaymentMethod/sponsoredCall.js"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  claimFpcSponsoredFee,
  parseClaimFpcPolicyManifest,
  type ClaimFpcPolicy,
  type ClassWitnessInput,
  type NameClaimWitness,
} from "../feePaymentMethod/index.js"
import { buildRecoverAccountCall } from "../obsidion/alpha/account/recovery.js"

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

/**
 * A ClaimFPC-sponsored self-service recovery batch: the recover entrypoint rides as a
 * ByClass-whitelisted inner call, paid by the account's SubscriptionNote — the rail that works
 * on live networks, where the drainable sponsorFPC deliberately runs dry. The account must hold
 * a subscription; `sponsor.subscribe` switches to `subscribe_with_name_claim` for an account
 * that mints one in the same tx. `isSetup` picks `recover_account_setup` for a never-initialized
 * account, independent of the rail (an initialized account can re-subscribe after an FPC move).
 *
 * Send with `{ from: NO_FROM, sendMessagesAs: user, additionalScopes: [user], fee }`.
 */
export async function buildSponsoredRecovery(
  wallet: ObsidionWallet,
  sponsor: ClaimSponsorContext,
  user: AztecAddress,
  secretKey: Fr,
  newPubKeyX: Uint8Array,
  newPubKeyY: Uint8Array,
  isSetup: boolean,
): Promise<{ payload: ExecutionPayload; fee: ReturnType<typeof claimFpcSponsoredFee> }> {
  const recoverCall = await buildRecoverAccountCall(
    user,
    secretKey,
    newPubKeyX,
    newPubKeyY,
    isSetup,
  )
  const instance = await wallet.pxe.getContractInstance(user)
  if (!instance) throw new Error("user account instance not registered in PXE")
  const classWitness = await contractClassWitness(instance)
  const opts = {
    fpcAddress: sponsor.fpcAddress,
    fpcArtifact: sponsor.fpcArtifact,
    policy: sponsor.policy,
    user,
    innerCalls: [recoverCall],
    classWitnesses: [classWitness],
  }
  const payload = sponsor.subscribe
    ? await buildClaimSubscribePayload({ ...opts, claim: sponsor.subscribe.claim })
    : await buildClaimSponsorPayload(opts)
  return { payload, fee: claimFpcSponsoredFee([recoverCall]) }
}
