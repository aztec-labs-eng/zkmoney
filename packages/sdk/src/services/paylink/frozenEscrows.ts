import type { AztecAddress } from "@aztec/aztec.js/addresses"
import type { Fr } from "@aztec/aztec.js/fields"
import type { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import { derivePublicKeyFromSecretKey, hashPublicKey } from "@aztec/stdlib/keys"
import {
  deriveRefundOwnerAddress,
  type RefundOwner,
} from "@oxide/oxide-lib/refund_authorization.js"
import type { FrozenEscrow } from "../FrozenRefundMigrationRuntime.js"
import type { CreatedPaylinkParams, PaylinkService } from "../PaylinkService.js"
import type { TransferEventSource } from "../transferEventSource.js"
import { derivePaylinkFallbackSecretKey, type PaylinkKeyMaterial } from "./paylinkKeys.js"
import { makePaylinkSpendMetadataResolver } from "./paylinkSpendMetadata.js"

/**
 * A link's escrow as a refund owner. Its address commits to no passkey, so the creator authorizes the
 * refund with the fallback key: no prompt.
 */
export async function paylinkRefundOwner(
  instance: ContractInstanceWithAddress,
  keys: PaylinkKeyMaterial,
  fallbackSecret: Fr,
): Promise<RefundOwner> {
  const masterFallbackSecretKey = derivePaylinkFallbackSecretKey(fallbackSecret)
  const fallbackKey = await derivePublicKeyFromSecretKey(masterFallbackSecretKey)
  if (!(await hashPublicKey(fallbackKey)).equals(keys.fallbackKeyHash))
    throw new Error("The fallback secret does not derive the payment link's fallback key")
  const owner: RefundOwner = {
    address: instance.address,
    publicKeys: keys.publicKeys,
    instance: {
      contractClassId: instance.originalContractClassId,
      salt: instance.salt,
      initializationHash: instance.initializationHash,
      deployer: instance.deployer,
    },
    authorizer: { kind: "fallbackKey", masterFallbackSecretKey },
  }
  if (!(await deriveRefundOwnerAddress(owner)).equals(instance.address))
    throw new Error("The payment link's keys do not derive its escrow")
  return owner
}

/**
 * The account's payment link escrows on a source rollup, registered in its wallet. Links come from the
 * funding transfers the account sent, whose created lane the master secret recovers, and from `hints`
 * for links with no lane (bring-your-own keys). A lane or hint that does not rebuild its escrow throws,
 * so a scan is never partial. A link neither one names is not found.
 */
export async function discoverFrozenEscrows(o: {
  /** Bound to the source rollup's wallet and the account. */
  paylinkService: Pick<PaylinkService, "recoverPaylinkFromTransfer" | "reconstructPaylinkContract">
  events: Pick<TransferEventSource, "headBlock" | "listIncoming">
  account: AztecAddress
  masterSecret: Fr
  hints: CreatedPaylinkParams[]
}): Promise<FrozenEscrow[]> {
  const me = o.account.toString().toLowerCase()
  const head = await o.events.headBlock()
  // What the escrow address derives from.
  const escrowKey = (link: CreatedPaylinkParams) =>
    [link.secret, link.fallbackKeyHash, link.classId].map(String).join(":")
  const links = new Map<string, CreatedPaylinkParams>()
  for (const event of await o.events.listIncoming(1, head + 1)) {
    if (!event.paylinkCreated || event.from.toLowerCase() !== me) continue
    const link = await o.paylinkService.recoverPaylinkFromTransfer(event, o.masterSecret)
    if (!link) throw new Error("A payment link the account created does not rebuild its escrow")
    links.set(escrowKey(link), link)
  }
  for (const hint of o.hints) {
    if (!links.has(escrowKey(hint))) links.set(escrowKey(hint), hint)
  }
  const escrows: FrozenEscrow[] = []
  for (const link of links.values()) {
    const { instance, keys } = await o.paylinkService.reconstructPaylinkContract(link)
    escrows.push({
      owner: await paylinkRefundOwner(instance, keys, link.fallbackSecret),
      // Each frozen note spends with the transaction that created it, which a later transfer to the
      // escrow does not share with the link's deposit.
      resolveSpendMetadata: makePaylinkSpendMetadataResolver(instance, undefined, keys),
    })
  }
  return escrows
}
