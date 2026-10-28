/**
 * What the pot-signature receiver needs from this browser: which pots it holds (the local link
 * index), each roster + signer pubkeys (from the fragment), the chain binding for the signed
 * message (from the live node), and each member's tag for routing (fragment tags, else the contact
 * book).
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { computeContractAddressFromInstance, type ContractInstance } from "@aztec-labs/stdlib/contract"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  computePotProposalHash,
  computeSplitImmutablesHash,
  encodePotPubkey,
  packSplitConfigData,
  potProposalFromWire,
  reconstructPaylinkPublicKeys,
  verifyPotJoin,
  verifyPotSignature,
  type ObsidionWallet,
  type PaylinkParams,
} from "@obsidion/sdk"
import {
  ContactStorage,
  type Contact,
  type PotNotificationContext,
  type PotRoster,
  type PotRosterResolver,
  type PotSenderBindingResolver,
  type PotJoinVerifier,
  type PotSignatureVerifier,
} from "@obsidion/front-core"
import { verifyTag } from "../contacts/registryResolution"
import { listLinkRecords, type DraftStorage } from "./linkRecords"
import { resolveMemberLabels, type MemberContactLike } from "./memberLabels"
import { decodeSplitFragment } from "./splitLink"

const addressByFragment = new Map<string, Promise<AztecAddress>>()

/** The escrow address from a roster link's fragment: the class the link names, salt 0, no
 * deployer, the public keys the link's secret and fallback hash rebuild, and the immutables the
 * roster, config, token and arrival portal hash to. */
export function paylinkEscrowAddress(
  fragment: string,
  params: PaylinkParams,
): Promise<AztecAddress> {
  let pending = addressByFragment.get(fragment)
  if (!pending) {
    pending = (async () => {
      const classId = params.classId
      const publicKeys = await reconstructPaylinkPublicKeys(params.secret, params.fallbackKeyHash)
      const members = params.members ?? []
      if (params.potThreshold === undefined || params.potExpiresAt === undefined) {
        throw new Error("pot link carries no config")
      }
      const token =
        params.potToken ??
        (await ContractService.getInstance().getContractAddress(DEFAULT_CONTRACTS.oxideToken))
      if (!token) throw new Error("no token address for this deployment")
      const preInstance: ContractInstance = {
        currentContractClassId: classId,
        originalContractClassId: classId,
        initializationHash: Fr.ZERO,
        publicKeys,
        salt: new Fr(0n),
        deployer: AztecAddress.ZERO,
        version: 2,
        immutablesHash: computeSplitImmutablesHash(
          members,
          params.signerPubkeys ?? [],
          packSplitConfigData({
            mode: params.potMode ?? "multisig",
            threshold: params.potThreshold,
            memberCount: members.length,
            expiresAt: params.potExpiresAt,
          }),
          token,
          params.potArrivalPortal ?? EthAddress.ZERO,
        ),
      }
      return computeContractAddressFromInstance(preInstance)
    })()
    addressByFragment.set(fragment, pending)
    // A failed read (no token address yet) is retried on the next call.
    pending.catch(() => addressByFragment.delete(fragment))
  }
  return pending
}

export function rosterFromParams(params: PaylinkParams): PotRoster {
  return {
    memberAddresses: (params.members ?? []).map((m) => m.toString()),
    signerPubkeys: (params.signerPubkeys ?? []).map(encodePotPubkey),
  }
}

/** Finds the pot among the links this browser created or opened. */
export function createPotRosterResolver(storage: DraftStorage): PotRosterResolver {
  return {
    async resolvePotRoster(potAddress: string): Promise<PotRoster | null> {
      const needle = potAddress.toLowerCase()
      for (const record of listLinkRecords(storage)) {
        if (record.flavor !== "split") continue
        try {
          const params = decodeSplitFragment(record.fragment)
          const address = await paylinkEscrowAddress(record.fragment, params)
          if (address.toString().toLowerCase() === needle) return rosterFromParams(params)
        } catch {
          // A stale or foreign fragment never blocks the others.
        }
      }
      return null
    },
  }
}

/** Every split link this browser holds, paired with the escrow its signatures are keyed on. */
export async function knownPotContexts(storage: DraftStorage): Promise<PotNotificationContext[]> {
  const pots: PotNotificationContext[] = []
  for (const record of listLinkRecords(storage)) {
    if (record.flavor !== "split") continue
    try {
      const params = decodeSplitFragment(record.fragment)
      const address = await paylinkEscrowAddress(record.fragment, params)
      pots.push({
        potAddress: address.toString(),
        fragment: record.fragment,
        ...(record.name ? { name: record.name } : {}),
        ...(params.potThreshold !== undefined ? { threshold: params.potThreshold } : {}),
        creatorOnly: params.potMode === "creator-only",
      })
    } catch {
      // A stale or foreign fragment never blocks the others.
    }
  }
  return pots
}

export async function chainBinding(wallet: ObsidionWallet): Promise<{ chainId: Fr; version: Fr }> {
  const info = await wallet.node.getNodeInfo()
  return { chainId: new Fr(info.l1ChainId), version: new Fr(info.rollupVersion) }
}

/** Schnorr check over the escrow-bound message; throws (→ receiver defers) until the wallet is up. */
export function createPotSignatureVerifier(
  getWallet: () => ObsidionWallet | undefined,
): PotSignatureVerifier {
  return {
    async verify(input) {
      const wallet = getWallet()
      if (!wallet) throw new Error("wallet not ready")
      const proposal = potProposalFromWire(input.proposal)
      const binding = await chainBinding(wallet)
      const valid = await verifyPotSignature({
        pubkey: input.pubkey,
        potAddress: AztecAddress.fromStringUnsafe(input.potAddress),
        ...binding,
        proposal,
        signature: input.signature,
      })
      return { valid, proposalHash: computePotProposalHash(proposal) }
    },
  }
}

/** Schnorr check of a join attestation; throws (→ receiver defers) until the wallet is up. */
export function createPotJoinVerifier(
  getWallet: () => ObsidionWallet | undefined,
): PotJoinVerifier {
  return {
    async verify(input) {
      const wallet = getWallet()
      if (!wallet) throw new Error("wallet not ready")
      const binding = await chainBinding(wallet)
      let l1Account: EthAddress
      try {
        l1Account = EthAddress.fromString(input.l1Account)
      } catch {
        return false
      }
      return verifyPotJoin({
        ...binding,
        potAddress: AztecAddress.fromStringUnsafe(input.potAddress),
        memberIndex: input.memberIndex,
        member: AztecAddress.fromStringUnsafe(input.member),
        l1Account,
        pubkey: input.pubkey,
        signature: input.signature,
      })
    },
  }
}

/** Registry identity for a tag — fresh manifest, never the contact cache. */
export function createPotSenderBindingResolver(): PotSenderBindingResolver {
  return {
    resolveTagIdentity: (tag) => verifyTag(tag),
  }
}

/** Roster tags in slot order for XMTP routing: a contact with that address, else the fragment's. */
export async function rosterTags(params: PaylinkParams): Promise<(string | null)[]> {
  const contacts: Contact[] = await ContactStorage.get()
    .getEntries()
    .catch(() => [])
  return resolveMemberLabels(params, contacts as MemberContactLike[], "").map((l) => l.tag)
}
