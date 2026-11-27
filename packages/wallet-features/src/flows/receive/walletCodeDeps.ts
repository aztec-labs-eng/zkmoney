import {
  isUnfundedSipaDeposit,
  randomCodeRequestId,
  type Page,
  type Requests,
  type Session,
} from "@obsidion/front-core/headless"
import { createAndStoreRequestLink } from "../requests/requestLinkCreation"
import { CODE_ADDRESS_MAX_AGE_MS, receiveCodeId, type CodeDeps } from "../../receive/receiveCode"
import type { SipaAddresses } from "../deposit/sipaAddresses"

/**
 * What Receive's live code reads and writes in the wallet: its saved code, the next ready address,
 * and the request a code mints. Null until the session has its token, SIPA addresses and code store.
 */
export function walletCodeDeps(
  session: Pick<Session, "sipaDeposits" | "receiveCodes" | "token" | "network"> & {
    sipaAddresses: SipaAddresses | null
    requests: Requests
    page: Pick<Page, "platform">
  },
  wallet: { tag: string; networkId: string; requester?: string },
): CodeDeps | null {
  const { requests, sipaDeposits, sipaAddresses, receiveCodes, token } = session
  if (!token || !sipaAddresses || !receiveCodes) return null
  const { tag, networkId, requester } = wallet
  return {
    codes: receiveCodes,
    id: receiveCodeId(networkId, tag),
    requester,
    readyAddress: () =>
      sipaAddresses.readyAddress(CODE_ADDRESS_MAX_AGE_MS).catch((err) => {
        console.warn("[receive] no ready address:", err)
        return null
      }),
    mint: async (args) => {
      const info = await (await token.ready()).fetchTokenInformation()
      return createAndStoreRequestLink(
        {
          requestId: randomCodeRequestId(),
          compact: true,
          requesterTag: tag,
          requesterAddress: requester,
          tokenAddress: info.address,
          tokenDecimals: info.decimals,
          tokenSymbol: info.symbol,
          networkId,
          baseUrl: session.page.platform.links.requestOrigin(session.network),
          ...args,
        },
        requests,
        async (sipa) => (await sipaDeposits.get(sipa))?.origin,
      )
    },
    cancel: (requestId) => requests.cancel(requestId),
    paid: async (code) => {
      const saved = (await requests.all()).find((r) => r.id === code.requestId)
      if (saved?.status === "fulfilled") return true
      if (!code.address) return false
      const record = await sipaDeposits.get(code.address)
      return !!record && !isUnfundedSipaDeposit(record)
    },
  }
}
