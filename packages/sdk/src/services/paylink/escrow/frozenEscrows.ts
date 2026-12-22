import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { createLogger } from "@aztec-labs/foundation/log"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import { derivePublicKeyFromSecretKey, hashPublicKey } from "@aztec-labs/stdlib/keys"
import type { ContractName, ContractService } from "@obsidion/contracts"
import { deriveRefundOwnerAddress, type RefundOwner } from "@oxide/oxide-lib/migration_signature.js"
import type { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js"
import type { FrozenEscrow } from "../../migration/FrozenRefundMigrationRuntime.js"
import type { CreatedPaylinkParams, PaylinkService } from "../PaylinkService.js"
import type { TransferEventSource } from "../../token/transferEventSource.js"
import { registerEscrow } from "./escrowRegistration.js"
import { derivePaylinkFallbackSecretKey, type PaylinkKeyMaterial } from "./paylinkKeys.js"
import { makePaylinkSpendMetadataResolver } from "../claim/paylinkSpendMetadata.js"

const log = createLogger("wallet-sdk:frozen-escrows")

export async function paylinkRefundOwner(
  instance: ContractInstanceWithAddress,
  keys: PaylinkKeyMaterial,
  fallbackSecret: Fr,
): Promise<RefundOwner | undefined> {
  const fbskM = derivePaylinkFallbackSecretKey(fallbackSecret)
  const fallbackKey = await derivePublicKeyFromSecretKey(fbskM)
  if (!(await hashPublicKey(fallbackKey)).equals(keys.fallbackKeyHash)) return
  const owner: RefundOwner = {
    address: instance.address,
    publicKeys: keys.publicKeys,
    instance: {
      contractClassId: instance.originalContractClassId,
      salt: instance.salt,
      initializationHash: instance.initializationHash,
      deployer: instance.deployer,
    },
    signer: { kind: "fallbackKey", fbskM },
  }
  if (!(await deriveRefundOwnerAddress(owner)).equals(instance.address)) return
  return owner
}

export async function discoverFrozenEscrows(o: {
  paylinkService: Pick<PaylinkService, "recoverPaylinkFromTransfer">
  escrows: { wallet: ObsidionWallet; contractService: ContractService }
  events: Pick<TransferEventSource, "headBlock" | "listIncoming">
  account: AztecAddress
  masterSecret: Fr
  hints: CreatedPaylinkParams[]
}): Promise<FrozenEscrow[]> {
  const me = o.account.toString().toLowerCase()
  const head = await o.events.headBlock()
  const escrowKey = (link: CreatedPaylinkParams) =>
    [link.secret, link.fallbackKeyHash, link.classId].map(String).join(":")
  const copies = new Map<string, CreatedPaylinkParams[]>()
  const add = (link: CreatedPaylinkParams) =>
    copies.set(escrowKey(link), [...(copies.get(escrowKey(link)) ?? []), link])
  for (const event of await o.events.listIncoming(1, head + 1)) {
    if (!event.paylinkCreated || event.from.toLowerCase() !== me) continue
    const link = await o.paylinkService.recoverPaylinkFromTransfer(event, o.masterSecret)
    if (link) add(link)
    else log.warn(`the link ${event.txHash} funded does not rebuild its escrow`)
  }
  o.hints.forEach(add)
  const escrows: FrozenEscrow[] = []
  for (const links of copies.values()) {
    let escrow: FrozenEscrow | undefined
    for (const link of links) {
      escrow = await frozenEscrow(o.escrows, link)
      if (escrow) break
    }
    if (escrow) escrows.push(escrow)
    else log.warn("a payment link's own material does not rebuild its escrow")
  }
  return escrows
}

async function frozenEscrow(
  deps: { wallet: ObsidionWallet; contractService: ContractService },
  link: CreatedPaylinkParams,
): Promise<FrozenEscrow | undefined> {
  const classes = await deps.contractService.getKnownClassIds(link.paylinkType as ContractName)
  if (!classes.includes(link.classId.toString())) return
  const tag = link.escrowTagSecret
  if (tag && (tag.isZero() || !tag.isOnCurve())) return
  const { instance, keys } = await registerEscrow(deps, link)
  const owner = await paylinkRefundOwner(instance, keys, link.fallbackSecret)
  if (!owner) return
  return {
    owner,
    resolveSpendMetadata: makePaylinkSpendMetadataResolver(instance, undefined, keys),
  }
}
