/**
 * What the pot-signature receiver needs from this browser: which pots it holds (the local link
 * index), each roster + signer pubkeys (from the fragment), the chain binding for the signed
 * message (from the live node), and each member's tag for routing (fragment tags, else the contact
 * book).
 */
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  computeContractAddressFromInstance,
  getContractClassFromArtifact,
  type ContractInstance,
} from "@aztec/stdlib/contract"
import type { ContractName } from "@obsidion/core/types"
import {
  ContractService,
  computeSplitProposalHash,
  encodePotPubkey,
  reconstructPaylinkPublicKeys,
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
  type PotSignatureVerifier,
} from "@obsidion/front-core"
import { verifyTag } from "../contacts/registryResolution"
import { listLinkRecords, type DraftStorage } from "./linkRecords"
import { resolveMemberLabels, type MemberContactLike } from "./memberLabels"
import { decodeSplitFragment } from "./splitLink"

const addressByFragment = new Map<string, Promise<AztecAddress>>()
const classIdByFlavor = new Map<string, Promise<Fr>>()

/**
 * The class a paylink flavor deploys at, preferring the served profile's pinned value. The bundled
 * artifact answers for the rest: a boot with no profile, and a profile whose deployment predates
 * the flavor (no published profile carries `paylinkSplit` yet). Cached per flavor — a class id
 * cannot change within a session.
 */
function paylinkClassId(paylinkType: ContractName): Promise<Fr> {
  let pending = classIdByFlavor.get(paylinkType)
  if (!pending) {
    pending = (async () => {
      const contracts = ContractService.getInstance()
      const configured = pinnedClassId(contracts, paylinkType)
      if (configured) return Fr.fromString(configured)
      const artifact = await contracts.getArtifactForContract(paylinkType)
      return (await getContractClassFromArtifact(artifact)).id
    })()
    classIdByFlavor.set(paylinkType, pending)
  }
  return pending
}

/** `getConfiguredClassId` throws for a contract the profile does not describe; that is a flavor
 * the deployment predates, not a broken profile. */
function pinnedClassId(contracts: ContractService, name: ContractName): string | undefined {
  try {
    return contracts.getConfiguredClassId(name)
  } catch {
    return undefined
  }
}

/** The escrow address from a roster link's fragment: the flavor's pinned class, salt 0, no
 * deployer, and the public keys the link's secret rebuilds. */
export function paylinkEscrowAddress(
  fragment: string,
  params: PaylinkParams,
): Promise<AztecAddress> {
  let pending = addressByFragment.get(fragment)
  if (!pending) {
    pending = (async () => {
      const classId = await paylinkClassId(params.paylinkType as ContractName)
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
      const amounts = input.amountsAtomic.map((a) => BigInt(a))
      const binding = await chainBinding(wallet)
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
