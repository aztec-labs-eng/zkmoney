/**
 * What the pot-signature receiver needs from this browser: which pots and groups it holds (the
 * local link index), each roster + signer pubkeys (from the fragment), the chain binding for the
 * signed message (from the live node), and each member's tag for routing (fragment tags, else the
 * contact book).
 */
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { computeContractAddressFromInstance, type ContractInstance } from "@aztec/stdlib/contract"
import { EXPECTED_PAYLINK_CLASS_IDS } from "@obsidion/core/constants"
import type { ContractName } from "@obsidion/core/types"
import {
  computeGroupProposalHash,
  computeSplitProposalHash,
  encodePotPubkey,
  groupPayoutFromRosterAmounts,
  reconstructPaylinkPublicKeys,
  verifyGroupSignature,
  verifyPotSignature,
  type ObsidionWallet,
  type PaylinkParams,
} from "@obsidion/sdk"
import {
  ContactStorage,
  type Contact,
  type PotRoster,
  type PotRosterResolver,
  type PotSenderBindingResolver,
  type PotSignatureVerifier,
} from "@obsidion/front-core"
import { verifyTag } from "../contacts/registryResolution"
import { decodeGroupFragment } from "./groupLink"
import { listLinkRecords, type DraftStorage } from "./linkRecords"
import { resolveMemberLabels, type MemberContactLike } from "./memberLabels"
import { decodeSplitFragment } from "./splitLink"

const addressByFragment = new Map<string, Promise<AztecAddress>>()

/** The escrow address from a roster link's fragment: the flavor's pinned class, salt 0, no
 * deployer, and the public keys the link's secret rebuilds. */
export function paylinkEscrowAddress(
  fragment: string,
  params: PaylinkParams,
): Promise<AztecAddress> {
  let pending = addressByFragment.get(fragment)
  if (!pending) {
    pending = (async () => {
      const classId = Fr.fromString(EXPECTED_PAYLINK_CLASS_IDS[params.paylinkType as ContractName]!)
      const publicKeys = await reconstructPaylinkPublicKeys(params.secret, params.taggingPublicKey)
      const preInstance: ContractInstance = {
        currentContractClassId: classId,
        originalContractClassId: classId,
        initializationHash: params.initHash,
        publicKeys,
        salt: new Fr(0n),
        deployer: AztecAddress.ZERO,
        version: 2,
        immutablesHash: Fr.ZERO,
      }
      return computeContractAddressFromInstance(preInstance)
    })()
    addressByFragment.set(fragment, pending)
  }
  return pending
}

export function rosterFromParams(params: PaylinkParams): PotRoster {
  return {
    memberAddresses: (params.members ?? []).map((m) => m.toString()),
    signerPubkeys: (params.signerPubkeys ?? []).map(encodePotPubkey),
  }
}

/** Finds the pot or group among the links this browser created or opened. */
export function createPotRosterResolver(storage: DraftStorage): PotRosterResolver {
  return {
    async resolvePotRoster(potAddress: string): Promise<PotRoster | null> {
      const needle = potAddress.toLowerCase()
      for (const record of listLinkRecords(storage)) {
        if (record.flavor !== "split" && record.flavor !== "group") continue
        try {
          const params =
            record.flavor === "group"
              ? decodeGroupFragment(record.fragment)
              : decodeSplitFragment(record.fragment)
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

export async function chainBinding(wallet: ObsidionWallet): Promise<{ chainId: Fr; version: Fr }> {
  const info = await wallet.node.getNodeInfo()
  return { chainId: new Fr(info.l1ChainId), version: new Fr(info.rollupVersion) }
}

/**
 * Schnorr check over the escrow-bound message; throws (→ receiver defers) until the wallet is up.
 * Pots and groups sign under separate domains, so the flavor picks the message; a group's hash
 * additionally covers the salt and the close flag the wire carries.
 */
export function createPotSignatureVerifier(
  getWallet: () => ObsidionWallet | undefined,
): PotSignatureVerifier {
  return {
    async verify(input) {
      const wallet = getWallet()
      if (!wallet) throw new Error("wallet not ready")
      const amounts = input.amountsAtomic.map((a) => BigInt(a))
      const binding = await chainBinding(wallet)
      if (input.potKind === "group") {
        const payout = groupPayoutFromRosterAmounts(amounts, input.salt ?? "", input.closesGroup)
        const valid = await verifyGroupSignature({
          pubkey: input.pubkey,
          groupAddress: AztecAddress.fromStringUnsafe(input.potAddress),
          ...binding,
          payout,
          signature: input.signature,
        })
        return { valid, proposalHash: computeGroupProposalHash(payout) }
      }
      const valid = await verifyPotSignature({
        pubkey: input.pubkey,
        potAddress: AztecAddress.fromStringUnsafe(input.potAddress),
        ...binding,
        amounts,
        signature: input.signature,
      })
      return { valid, proposalHash: computeSplitProposalHash(amounts) }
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
