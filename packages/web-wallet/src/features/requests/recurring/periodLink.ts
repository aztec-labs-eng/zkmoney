import type { ContractService, ObsidionWallet } from "@obsidion/sdk"
import { buildRequestShareUrl, RequestStorage, sipaLinkPreimage } from "@obsidion/front-core"
import { getSipaDepositGateway } from "../../deposit/sipaGateway"
import { loadWalletIdentity } from "../../identity/walletIdentity"
import { CODE_ADDRESS_MAX_AGE_MS } from "../../receive/receiveCode"
import { recordedSipaOrigin, requestLinkOrigin } from "../requestLinkCreation"

/**
 * A request link for one unpaid period that also holds an Ethereum deposit address, so a payer
 * without zk.money can pay it. The address is the period's own, so its deposit marks that period
 * paid. Null when no address is ready yet.
 */
export async function periodEthereumLink(
  rowId: string,
  wallet: ObsidionWallet,
  contractService: ContractService,
): Promise<string | null> {
  const identity = loadWalletIdentity()
  if (!identity?.handle) return null
  const store = RequestStorage.get()
  let row = await store.findById(rowId)
  if (!row) return null
  if (!row.sipaAddress) {
    const ready = await getSipaDepositGateway().readyAddress(
      wallet,
      contractService,
      identity.handle,
      CODE_ADDRESS_MAX_AGE_MS,
    )
    if (!ready) return null
    const origin = await recordedSipaOrigin(ready.address)
    row = await store.attachSipa(rowId, {
      sipaAddress: ready.address,
      requesterTag: identity.handle,
      ...(identity.address && { requesterAddress: identity.address }),
      ...(origin && { sipaPreimage: sipaLinkPreimage(origin) }),
    })
    if (!row?.sipaAddress) return null
  }
  return buildRequestShareUrl(row, identity.handle, requestLinkOrigin())
}
