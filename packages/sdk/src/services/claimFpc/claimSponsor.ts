/**
 * Shared collaborators for ClaimFPC-sponsored (`NO_FROM`) batches — the pieces every sponsored
 * leg needs regardless of the operation it wraps (paylink create/claim, withdraw): the sponsor
 * context shape, FPC registration, the ByClass witness for whitelist matching, and the
 * `authorize_intents` account call that authorizes delegated token spends inside the batch.
 */
import { computeSaltedInitializationHash } from "@aztec-labs/stdlib/contract"
import type { ContractInstancePreimageWithAddress } from "@aztec-labs/stdlib/contract"
import { Contract, type ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractArtifact, FunctionCall } from "@aztec-labs/stdlib/abi"
import type { AuthWitness } from "@aztec-labs/stdlib/auth-witness"
import {
  type ContractService,
  DEFAULT_CONTRACTS,
  ensureContractRegisteredInPXE,
} from "@obsidion/contracts"

import { WalletError } from "@obsidion/core/errors"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { ChainInfo } from "@aztec-labs/entrypoints/interfaces"
import {
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
} from "../../feePaymentMethod/claimFpc/sponsoredCall.js"
import type { AlphaAuthProvider } from "../../obsidion/alpha/auth/AlphaAuthProvider.js"
import {
  parseClaimFpcPolicyManifest,
  railByName,
  type ClaimFpcGateKind,
  type ClaimFpcGateWitness,
  type ClaimFpcPolicy,
  type ClaimFpcRailPolicy,
  type ClaimFpcRailTerms,
  type ClassWitnessInput,
} from "../../feePaymentMethod/index.js"

/**
 * First-transaction subscribe context: when present, the sponsored leg rides `subscribe` instead of
 * `sponsor`, so ONE tx opens the rail's allowance and runs the batched operation. `gate`
 * carries the witnesses the rail's gate consumes.
 */
export interface ClaimSubscribeContext {
  gate: ClaimFpcGateWitness
}

/**
 * ClaimFPC sponsorship inputs for the `NO_FROM`, gasless legs. The account-entrypoint
 * (self-paid) methods take none of this; the sponsored methods wrap the SAME TEE-attested op in
 * a ClaimFPC batch instead of paying through the sender's account. Rate limiting is the rail's
 * own AllowanceNote — no client-managed state.
 */
export interface ClaimSponsorContext extends ClaimFpcRailTerms {
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
  /** The rail this leg rides, and the gate its subscribe has to satisfy. */
  railId: number
  gate: ClaimFpcGateKind
  policy: ClaimFpcPolicy
  subscribe?: ClaimSubscribeContext
  /**
   * The account whose allowance note the batch spends when it is not the acting account: the
   * FPC's `user`, read as a scope beside the acting account. Absent means the acting account pays.
   */
  payer?: AztecAddress
}

/** The context of a batch on `rail` of the ClaimFPC at `fpcAddress`, with no subscribe leg. */
export function claimSponsorOf(
  rail: ClaimFpcRailPolicy,
  fpcAddress: AztecAddress,
  fpcArtifact: ContractArtifact,
): ClaimSponsorContext {
  const { name: _name, ...terms } = rail
  return { ...terms, fpcAddress, fpcArtifact }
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
  const { rails, fpcAddress } = await loadClaimFpcRails(contractService)
  return { rail: railByName(rails, railName), fpcAddress }
}

/** The current ClaimFPC's address and its parsed rails, parsed once per published manifest. */
async function loadClaimFpcRails(
  contractService: ContractService,
): Promise<{ rails: ClaimFpcRailPolicy[]; fpcAddress: AztecAddress | undefined }> {
  const { meta, address: fpcAddress } = await contractService.getContractRecord(
    DEFAULT_CONTRACTS.claimFpc,
  )
  const manifest = meta?.policyManifest
  if (!manifest || typeof manifest !== "object") {
    return { rails: await parseClaimFpcPolicyManifest(manifest), fpcAddress }
  }

  const cached = railsCache.get(manifest)
  if (cached) return { rails: await cached, fpcAddress }

  const rails = parseClaimFpcPolicyManifest(manifest).catch((error) => {
    railsCache.delete(manifest)
    throw error
  })
  railsCache.set(manifest, rails)
  return { rails: await rails, fpcAddress }
}

/**
 * The account's authorization of a sponsored batch: its account call, the operation's own intents
 * that call authorizes, and the one signature over them. One intent list feeds the signature, the
 * account call and the payload's capsule, since the account's intents note commits to exactly
 * that list. Spread the result into `buildSponsoredTeeOperation`'s args or the payload
 * builder's options.
 */
export async function authorizeSponsoredBatch(
  wallet: ObsidionWallet,
  contractService: ContractService,
  _sponsor: ClaimSponsorContext,
  user: AztecAddress,
  authProvider: Pick<AlphaAuthProvider, "createAuthWit">,
  ownIntents: Fr[],
  chainInfo: ChainInfo,
  signal?: AbortSignal,
): Promise<{
  accountCall: { call: FunctionCall; classWitness: ClassWitnessInput }
  intentHashes: Fr[]
  combinedAuthWitness: AuthWitness
}> {
  // The signature first: on the web it is a passkey assertion that has to land inside the click's
  // user-activation window, before anything slow.
  const combinedAuthWitness = await authProvider.createAuthWit(
    await computeIntentsOnlyAuthWitHash(user, chainInfo, ownIntents),
    { signal },
  )
  const accountCall = await buildAccountBatchCall(wallet, contractService, user, ownIntents)
  return { accountCall, intentHashes: ownIntents, combinedAuthWitness }
}

/**
 * Intents one earlier signature covers: the list it signed, which the batch's capsule carries, and
 * the signature itself while no transaction has written that list's intents note yet.
 */
export interface PreauthorizedIntents {
  intents: Fr[]
  witness?: AuthWitness
}

/** The send's intent is not in the list an earlier signature covers. */
export class PreauthorizationMismatchError extends Error {
  constructor() {
    super("the send's intent is not one the earlier signature authorized")
    this.name = "PreauthorizationMismatchError"
  }
}

/**
 * One signature over `intents` for `user`'s `authorize_intents`, made now for a later batch to
 * write or consume. It is a passkey prompt on the web.
 */
export async function signIntents(
  authProvider: Pick<AlphaAuthProvider, "createAuthWit">,
  user: AztecAddress,
  chainInfo: ChainInfo,
  intents: Fr[],
  signal?: AbortSignal,
): Promise<AuthWitness> {
  return authProvider.createAuthWit(await computeIntentsOnlyAuthWitHash(user, chainInfo, intents), {
    signal,
  })
}

/**
 * The authorization of a batch whose intent `own` an earlier signature covers, with no prompt: the
 * covered list for the capsule, and the account call with the stored signature while the list's
 * note is still to be written.
 */
export async function preauthorizedBatch(
  wallet: ObsidionWallet,
  contractService: ContractService,
  user: AztecAddress,
  own: Fr,
  pre: PreauthorizedIntents,
): Promise<{
  accountCall?: { call: FunctionCall; classWitness: ClassWitnessInput }
  intentHashes: Fr[]
  combinedAuthWitness?: AuthWitness
}> {
  if (!pre.intents.some((intent) => intent.equals(own))) throw new PreauthorizationMismatchError()
  if (!pre.witness) return { intentHashes: pre.intents }
  const accountCall = await buildAccountBatchCall(wallet, contractService, user, pre.intents)
  return { accountCall, intentHashes: pre.intents, combinedAuthWitness: pre.witness }
}

/**
 * The FPC's `gift_voucher` as a batch carries it: give `recipient` a single-use note on `toRail`,
 * paid from the batch's own rail. It costs the batch `giftVoucherCharge(toRail)`. A `BY_SELF` call
 * the TEE does not sign, so it rides `teeUnsignedInteractions` and matches the rail's gift leaf.
 * The send has to scope the recipient beside the sender: the note is tagged from the recipient to
 * itself.
 */
export function giftVoucherInteraction(
  wallet: ObsidionWallet,
  sponsor: ClaimSponsorContext,
  recipient: AztecAddress,
  toRail: ClaimFpcRailPolicy,
): ContractFunctionInteraction {
  // The typed binding omits `#[only_self]` functions; the artifact still has them.
  return Contract.at(sponsor.fpcAddress, sponsor.fpcArtifact, wallet).methods.gift_voucher!(
    sponsor.railId,
    recipient,
    toRail.railId,
  )
}

/** What a `gift_voucher` to `toRail` adds to its batch's `charge`: that rail's allowance. */
export function giftVoucherCharge(toRail: ClaimFpcRailPolicy): bigint {
  return toRail.allowance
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
  // AllowanceNote itself, SIPA events) is tagged with the FPC. A PXE that did not mint them
  // discovers them only with the FPC as a registered sender — so it is registered before the first
  // read, which is `has_allowance`.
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

/** The account call riding a sponsored batch: `authorize_intents` over the batch's intents. */
export async function buildAccountBatchCall(
  wallet: ObsidionWallet,
  contractService: ContractService,
  user: AztecAddress,
  intentHashes: Fr[],
): Promise<{ call: FunctionCall; classWitness: ClassWitnessInput }> {
  const instance = await wallet.pxe.getContractInstance(user)
  if (!instance)
    throw new WalletError("contract.missing", "user account instance not registered in PXE")
  const accountArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.obsidionAccountAlpha,
    user,
  )
  const methods = Contract.at(user, accountArtifact, wallet).methods
  const interaction = methods.authorize_intents!(padIntentHashes(intentHashes))
  const call = (await interaction.request()).calls[0]!
  return { call, classWitness: await contractClassWitness(instance) }
}

/**
 * Whether `user` holds an allowance note on THIS rail of THIS ClaimFPC instance: the only correct
 * input to the `subscribe` vs `sponsor` choice. The notes live in the deployed contract's storage
 * and name their rail, so a redeployed FPC answers false for every account that subscribed to the
 * previous one, and one rail says nothing about another.
 *
 * A utility (unconstrained) call: no transaction, no fee. Callers should memoize per
 * (user, fpcAddress, railId) rather than asking once per transaction.
 */
export async function hasClaimFpcAllowance(
  wallet: ObsidionWallet,
  fpcAddress: AztecAddress,
  fpcArtifact: ContractArtifact,
  user: AztecAddress,
  railId: number,
): Promise<boolean> {
  const contract = Contract.at(fpcAddress, fpcArtifact, wallet)
  // `from: user` scopes the utility's note view to the note's owner; without it PXE reads an empty
  // set and every account looks unsubscribed.
  const sim = await contract.methods.has_allowance!(user, railId).simulate({ from: user })
  return Boolean(sim.result)
}

/**
 * The most AZTEC, in base units, that one batch of `user` on the rail can cost now: what its note
 * holds, or the rail's whole allowance once the note can refill. 0 without a note.
 */
export async function claimFpcSpendable(
  wallet: ObsidionWallet,
  fpcAddress: AztecAddress,
  fpcArtifact: ContractArtifact,
  user: AztecAddress,
  railId: number,
): Promise<bigint> {
  const contract = Contract.at(fpcAddress, fpcArtifact, wallet)
  const sim = await contract.methods.get_allowance!(user, railId).simulate({ from: user })
  return BigInt(sim.result as bigint | number | string)
}

/** The rollup a link is stamped with (`PaylinkParams.chainId` / `rollupVersion`), as plain numbers. */
export async function linkChainInfo(
  wallet: ObsidionWallet,
): Promise<{ chainId: number; rollupVersion: number }> {
  const { l1ChainId, rollupVersion } = await wallet.getNodeIdentity()
  return { chainId: Number(l1ChainId), rollupVersion: Number(rollupVersion) }
}

/** Chain binding fields for authwit hashes: the wallet's cached snapshot, which its tx contexts use. */
export function chainInfoFields(wallet: ObsidionWallet): Promise<ChainInfo> {
  return wallet.getChainInfo()
}
