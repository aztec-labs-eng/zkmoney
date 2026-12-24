/**
 * Shared collaborators for ClaimFPC-sponsored (`NO_FROM`) batches — the pieces every sponsored
 * leg needs regardless of the operation it wraps (paylink create/claim, withdraw): the sponsor
 * context shape, FPC registration, and the `authorize_intents` account call that authorizes
 * delegated token spends inside the batch.
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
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

import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { ChainInfo } from "@aztec-labs/entrypoints/interfaces"
import {
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
} from "../../feePaymentMethod/claimFpc/sponsoredCall.js"
import type { AlphaAuthProvider } from "../../obsidion/alpha/auth/AlphaAuthProvider.js"
import {
  parseClaimFpcConfig,
  railByName,
  type ClaimFpcConfig,
  type ClaimFpcGateWitness,
  type ClaimFpcRail,
} from "../../feePaymentMethod/index.js"

/**
 * First-transaction subscribe context: when present, the sponsored leg rides `subscribe` instead of
 * `sponsor`, so ONE tx opens the rail's allowance and runs the batched operation. `gate`
 * carries the witnesses the rail's gate consumes.
 */
export interface ClaimSubscribeContext {
  gate: ClaimFpcGateWitness
}

/** A ClaimFPC a wallet can call. */
export interface DeployedClaimFpc {
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
  /** What the FPC's address commits to. */
  config: ClaimFpcConfig
}

/**
 * ClaimFPC sponsorship inputs for the `NO_FROM`, gasless legs. The account-entrypoint
 * (self-paid) methods take none of this; the sponsored methods wrap the SAME TEE-attested op in
 * a ClaimFPC batch instead of paying through the sender's account. Rate limiting is the rail's
 * own AllowanceNote — no client-managed state. The rail's fields are of the one this leg rides.
 */
export interface ClaimSponsorContext extends ClaimFpcRail, DeployedClaimFpc {
  subscribe?: ClaimSubscribeContext
  /**
   * The account whose allowance note the batch spends when it is not the acting account: the
   * FPC's `user`, read as a scope beside the acting account. Absent means the acting account pays.
   */
  payer?: AztecAddress
}

/**
 * The ClaimFPC's address and config with the declared rail, from one read of its record.
 * `getContractRecord` is what makes it one read: taken separately, the pair can span a config
 * change or a first registry fetch, and the contract refuses a config its address does not commit to.
 *
 * The rail is named, not indexed: a flow declares which sponsorship offer it rides, and the
 * deployment's published config decides which `rail_id` that is.
 */
export async function loadClaimFpcRail(
  contractService: ContractService,
  railName: string,
): Promise<{ rail: ClaimFpcRail; config: ClaimFpcConfig; fpcAddress: AztecAddress | undefined }> {
  const { meta, address } = await contractService.getContractRecord(DEFAULT_CONTRACTS.claimFpc)
  const { config, rails } = parseClaimFpcConfig(meta?.config)
  return { rail: railByName(rails, railName), config, fpcAddress: address }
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
  accountCall: FunctionCall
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
  accountCall?: FunctionCall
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
 * paid from the batch's own rail. It costs the batch `giftVoucherCharge(toRail)`. The TEE does not
 * sign it, so it rides `teeUnsignedInteractions`. The send has to scope the recipient beside the
 * sender: the note is tagged from the recipient to itself.
 */
export function giftVoucherInteraction(
  wallet: ObsidionWallet,
  sponsor: ClaimSponsorContext,
  recipient: AztecAddress,
  toRail: ClaimFpcRail,
): ContractFunctionInteraction {
  // The typed binding omits `#[only_self]` functions; the artifact still has them.
  return Contract.at(sponsor.fpcAddress, sponsor.fpcArtifact, wallet).methods.gift_voucher!(
    sponsor.railId,
    recipient,
    toRail.railId,
  )
}

/** What a `gift_voucher` to `toRail` adds to its batch's `charge`: that rail's allowance. */
export function giftVoucherCharge(toRail: ClaimFpcRail): bigint {
  return toRail.allowance
}

/** The FPCs that hold their config, per PXE. */
const configured = new WeakMap<object, Map<string, Promise<unknown>>>()

/**
 * Hands the FPC its config through `store_config`, once per PXE. Every other function of the FPC
 * reads it back from the PXE and checks it against the FPC's address.
 */
async function storeClaimFpcConfig(
  wallet: ObsidionWallet,
  { fpcAddress, fpcArtifact, config }: DeployedClaimFpc,
): Promise<void> {
  const stored = configured.get(wallet.pxe) ?? new Map<string, Promise<unknown>>()
  configured.set(wallet.pxe, stored)
  const key = fpcAddress.toString()
  const storing =
    stored.get(key) ??
    Contract.at(fpcAddress, fpcArtifact, wallet).methods.store_config!(config).simulate({
      from: NO_FROM,
    })
  stored.set(key, storing)
  await storing.catch((error: unknown) => {
    stored.delete(key)
    throw error
  })
}

/**
 * Registers the ClaimFPC in this PXE, with its config, so that its functions can run. Returns the
 * artifact for call building.
 */
export async function registerSponsorFpc(
  wallet: ObsidionWallet,
  sponsor: DeployedClaimFpc,
): Promise<ContractArtifact> {
  await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, sponsor.fpcAddress, () =>
    Promise.resolve(sponsor.fpcArtifact),
  )
  // Sponsored calls run with the FPC as msg_sender, so every note they mint for the user (the
  // AllowanceNote itself, SIPA events) is tagged with the FPC. A PXE that did not mint them
  // discovers them only with the FPC as a registered sender — so it is registered before the first
  // read, which is `has_allowance`.
  await wallet.registerSender(sponsor.fpcAddress)
  await storeClaimFpcConfig(wallet, sponsor)
  return sponsor.fpcArtifact
}

/** The account call riding a sponsored batch: `authorize_intents` over the batch's intents. */
async function buildAccountBatchCall(
  wallet: ObsidionWallet,
  contractService: ContractService,
  user: AztecAddress,
  intentHashes: Fr[],
): Promise<FunctionCall> {
  const accountArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.obsidionAccountAlpha,
    user,
  )
  const methods = Contract.at(user, accountArtifact, wallet).methods
  const interaction = methods.authorize_intents!(padIntentHashes(intentHashes))
  return (await interaction.request()).calls[0]!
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
