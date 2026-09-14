/**
 * Shared collaborators for ClaimFPC-sponsored (`NO_FROM`) batches — the pieces every sponsored
 * leg needs regardless of the operation it wraps (paylink create/claim, withdraw): the sponsor
 * context shape, FPC registration, the ByClass witness for whitelist matching, and the
 * `authorize_intents` account call that authorizes delegated token spends inside the batch.
 */
import { computeSaltedInitializationHash } from "@aztec/stdlib/contract"
import type { ContractInstancePreimageWithAddress } from "@aztec/stdlib/contract"
import { Contract, type ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { ContractArtifact, FunctionCall } from "@aztec/stdlib/abi"
import type { AuthWitness } from "@aztec/stdlib/auth-witness"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  ensureContractRegisteredInPXE,
} from "@obsidion/contracts"

import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import {
  computeIntentsOnlySignatureHash,
  padIntentHashes,
} from "../feePaymentMethod/sponsoredCall.js"
import type { AlphaAuthProvider } from "../obsidion/alpha/auth/AlphaAuthProvider.js"
import {
  KIND_BY_ADDRESS,
  parseClaimFpcPolicyManifest,
  railByName,
  type ClaimFpcGateKind,
  type ClaimFpcGateWitness,
  type ClaimFpcPolicy,
  type ClaimFpcPolicyManifest,
  type ClaimFpcRailPolicy,
  type ClassWitnessInput,
} from "../feePaymentMethod/index.js"

/**
 * First-transaction subscribe context: when present, the sponsored leg rides `subscribe` instead of
 * `sponsor`, so ONE tx claims the rail's subscription, (optionally) initializes the account, and
 * runs the batched operation. `gate` carries the witnesses the rail's gate consumes.
 */
export interface ClaimSubscribeContext {
  gate: ClaimFpcGateWitness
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
 * a ClaimFPC batch instead of paying through the sender's account. Rate limiting is the rail's
 * own SubscriptionNote — no client-managed state.
 */
export interface ClaimSponsorContext {
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
  /** The rail this leg rides, and the gate its subscribe has to satisfy. */
  railId: number
  gate: ClaimFpcGateKind
  policy: ClaimFpcPolicy
  subscribe?: ClaimSubscribeContext
}

const railsCache = new WeakMap<object, Promise<ClaimFpcRailPolicy[]>>()

/**
 * The ClaimFPC address plus the declared rail — id, gate kind and integrity-checked policy — from
 * one read of its record. `getContractRecord` is what makes it one read: taken separately, the pair
 * can span a config change or a first registry fetch and yield a policy that parses cleanly but
 * belongs to a different FPC instance, so every sponsored call fails simulation.
 *
 * The rail is named, not indexed: a flow declares which sponsorship offer it rides, and the
 * deployment's published manifest decides which `rail_id` that is.
 */
export async function loadClaimFpcPolicy(
  contractService: ContractService,
  railName: string,
): Promise<{ rail: ClaimFpcRailPolicy; fpcAddress: AztecAddress | undefined }> {
  const { meta, address: fpcAddress } = await contractService.getContractRecord(
    DEFAULT_CONTRACTS.claimFpc,
  )
  const manifest = meta?.policyManifest
  if (!manifest || typeof manifest !== "object") {
    return { rail: railByName(await parseClaimFpcPolicyManifest(manifest), railName), fpcAddress }
  }

  const cached = railsCache.get(manifest)
  if (cached) return { rail: railByName(await cached, railName), fpcAddress }

  const rails = parseClaimFpcPolicyManifest(manifest).catch((error) => {
    railsCache.delete(manifest)
    throw error
  })
  railsCache.set(manifest, rails)
  return { rail: railByName(await rails, railName), fpcAddress }
}

/**
 * Whether the named rail of a raw manifest whitelists every target BY_ADDRESS — parse only what
 * gets selected. A manifest without rails (an older version) never covers: its FPC class predates
 * rails, and this sdk cannot build batches for it.
 */
function manifestCoversTargets(
  manifest: unknown,
  railName: string,
  targets: AztecAddress[],
): boolean {
  const rails = (manifest as Partial<ClaimFpcPolicyManifest> | undefined)?.rails
  const entries = Array.isArray(rails)
    ? rails.find((rail) => rail?.name === railName)?.policy?.entries
    : undefined
  if (!Array.isArray(entries)) return false
  return targets.every((target) =>
    entries.some(
      (e) =>
        e.kind === KIND_BY_ADDRESS && e.target.toLowerCase() === target.toString().toLowerCase(),
    ),
  )
}

/**
 * The ClaimFPC whose declared rail covers every given BY_ADDRESS target — the current instance when
 * it does (the common case), else the first covering retired generation (an oxide portal roll leaves
 * the displaced FPC live and sponsoring its own generation's token/broadcaster). Falls back to
 * current when nothing covers, so the proof builder throws its precise per-call error.
 * ponytail: recompile between generations invalidates retired policies; redeploy everything.
 */
export async function loadClaimFpcPolicyForTargets(
  contractService: ContractService,
  railName: string,
  targets: AztecAddress[],
): Promise<{ rail: ClaimFpcRailPolicy; fpcAddress: AztecAddress | undefined }> {
  const current = await loadClaimFpcPolicy(contractService, railName)
  if (targets.length === 0) return current

  const { meta: metadata } = await contractService.getContractRecord(DEFAULT_CONTRACTS.claimFpc)
  if (manifestCoversTargets(metadata?.policyManifest, railName, targets)) return current

  const retired = Array.isArray(metadata?.retired)
    ? (metadata.retired as { address: string; policyManifest: unknown }[])
    : []
  for (const generation of retired) {
    if (generation.address.toLowerCase() === current.fpcAddress?.toString().toLowerCase()) continue
    if (!manifestCoversTargets(generation.policyManifest, railName, targets)) continue
    return {
      rail: railByName(await parseClaimFpcPolicyManifest(generation.policyManifest), railName),
      fpcAddress: AztecAddress.fromStringUnsafe(generation.address),
    }
  }
  return current
}

/**
 * The account's authorization of a sponsored batch: its account call, the operation's own intents
 * that call authorizes, and the one signature over them. The account call is the setup variant
 * while the subscribe context says the account is uninitialized. One intent list feeds the
 * signature, the account call and the payload's capsule, since the account's intents note commits
 * to exactly that list. Spread the result into `buildSponsoredTeeOperation`'s args or the payload
 * builder's options.
 */
export async function authorizeSponsoredBatch(
  wallet: ObsidionWallet,
  contractService: ContractService,
  sponsor: ClaimSponsorContext,
  user: AztecAddress,
  authProvider: Pick<AlphaAuthProvider, "createAuthWit">,
  ownIntents: Fr[],
  /** Initialize the account in this batch; defaults to the subscribe leg's answer. */
  setupPubkey = sponsor.subscribe?.setupPubkey,
): Promise<{
  accountCall: { call: FunctionCall; classWitness: ClassWitnessInput }
  intentHashes: Fr[]
  combinedAuthWitness: AuthWitness
}> {
  // The signature first: on the web it is a passkey assertion that has to land inside the click's
  // user-activation window, before anything slow.
  const combinedAuthWitness = await authProvider.createAuthWit(
    await computeIntentsOnlySignatureHash(ownIntents),
  )
  const accountCall = await buildAccountBatchCall(
    wallet,
    contractService,
    user,
    ownIntents,
    setupPubkey,
  )
  return { accountCall, intentHashes: ownIntents, combinedAuthWitness }
}

/**
 * The FPC's `gift_voucher` as a batch carries it: hand one use of `from`'s allowance on the batch's
 * rail to `recipient`, as a single-use note on `toRailId`. A `BY_SELF` call the TEE does not sign,
 * so it rides `teeUnsignedInteractions` and matches the rail's gift leaf. The send has to scope the
 * recipient beside the sender: the note is tagged from the recipient to itself.
 */
export function giftVoucherInteraction(
  wallet: ObsidionWallet,
  sponsor: ClaimSponsorContext,
  from: AztecAddress,
  recipient: AztecAddress,
  toRailId: number,
): ContractFunctionInteraction {
  // The typed binding omits `#[only_self]` functions; the artifact still has them.
  return Contract.at(sponsor.fpcAddress, sponsor.fpcArtifact, wallet).methods.gift_voucher!(
    from,
    sponsor.railId,
    recipient,
    toRailId,
  )
}

/** Register the on-chain ClaimFPC instance in this PXE; returns the artifact for call building. */
export async function registerSponsorFpc(
  wallet: ObsidionWallet,
  sponsor: ClaimSponsorContext,
): Promise<ContractArtifact> {
  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, sponsor.fpcAddress, () =>
    Promise.resolve(sponsor.fpcArtifact),
  )
  // Sponsored calls run with the FPC as msg_sender, so every note they mint for the user (the
  // SubscriptionNote itself, SIPA broadcasts) is tagged with the FPC. A PXE that did not mint them
  // discovers them only with the FPC as a registered sender — so it is registered before the first
  // read, which is `has_subscription`.
  await wallet.registerSender(sponsor.fpcAddress)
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
    user,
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
 * Whether `user` already holds a subscription to THIS rail of THIS ClaimFPC instance — the only
 * correct input to the `subscribe` vs `sponsor` choice. Subscription notes live in the deployed
 * contract's storage and name their rail, so a redeployed FPC answers false for every account that
 * subscribed to the previous one, riding one rail says nothing about another, and any local
 * "already subscribed" flag is wrong the moment either moves.
 *
 * A utility (unconstrained) call: no transaction, no fee. Callers should memoize per
 * (user, fpcAddress, railId) rather than asking once per transaction.
 */
export async function hasClaimFpcSubscription(
  wallet: ObsidionWallet,
  fpcAddress: AztecAddress,
  fpcArtifact: ContractArtifact,
  user: AztecAddress,
  railId: number,
): Promise<boolean> {
  const contract = Contract.at(fpcAddress, fpcArtifact, wallet)
  // `from: user` scopes the utility's note view to the subscription's owner; without it PXE reads
  // an empty set and every account looks unsubscribed.
  const sim = await contract.methods.has_subscription!(user, railId).simulate({ from: user })
  return Boolean(sim.result)
}

/**
 * Sponsored txs `user` still holds on the rail, summed over its notes; 0 without a subscription. A
 * stored 0 may still refill on the next batch, so this understates an allowance whose window has
 * lapsed.
 */
export async function claimFpcSubscriptionUses(
  wallet: ObsidionWallet,
  fpcAddress: AztecAddress,
  fpcArtifact: ContractArtifact,
  user: AztecAddress,
  railId: number,
): Promise<number> {
  const contract = Contract.at(fpcAddress, fpcArtifact, wallet)
  const sim = await contract.methods.get_subscription_uses!(user, railId).simulate({ from: user })
  return Number(sim.result)
}

/** The rollup a link is stamped with (`PaylinkParams.chainId` / `rollupVersion`), as plain numbers. */
export async function linkChainInfo(
  wallet: ObsidionWallet,
): Promise<{ chainId: number; rollupVersion: number }> {
  const info = await wallet.node.getNodeInfo()
  return { chainId: Number(info.l1ChainId), rollupVersion: Number(info.rollupVersion) }
}

/** Chain binding fields for authwit intent hashes. */
export async function chainInfoFields(
  wallet: ObsidionWallet,
): Promise<{ chainId: Fr; version: Fr }> {
  const info = await wallet.node.getNodeInfo()
  return { chainId: new Fr(info.l1ChainId), version: new Fr(info.rollupVersion) }
}
