/** Reads the account's published request links back from the chain, for a device that never saw them. */
import { WalletError } from "@obsidion/core/errors"
import {
  requestLinkCursor,
  requestLinkKey,
  scanRequestLinks,
  task,
  type Page,
  type RegistrationSeedStores,
  type RequestInlinePacket,
  type Requests,
  type Session,
  type StoredRequest,
  type Task,
} from "@obsidion/front-core/headless"
import { CODE_LIFETIME_MS } from "../../requests/codeLifetime"
import { shortRequestUrl } from "../shortLinks"
import { requestIn } from "./shortRequest"

/** What a code leaves to its reader: the account's own token and network. */
interface OwnToken {
  token: { address: string; decimals: number; symbol: string }
  networkId: string
}

/**
 * The outgoing request a published link stands for. Receive mints every one of them, each for
 * `CODE_LIFETIME_MS`, so its expiry dates it.
 */
function requestRow(
  packet: RequestInlinePacket,
  { token, networkId }: OwnToken,
  link: { linkIndex: number; shortLink: string },
  now: number,
): StoredRequest {
  const expiresAt = packet.expiresAt ?? now + CODE_LIFETIME_MS
  return {
    id: packet.requestId,
    contactTag: "",
    asset: packet.tokenSymbol ?? token.symbol,
    direction: "outgoing",
    status: "pending",
    createdAt: expiresAt - CODE_LIFETIME_MS,
    kind: "link",
    amountAtomic: packet.amountAtomic.toString(),
    tokenAddress: packet.tokenAddress ?? token.address,
    tokenDecimals: packet.tokenDecimals ?? token.decimals,
    ...(packet.note !== undefined && { note: packet.note }),
    expiresAt,
    networkId: packet.networkId || networkId,
    requesterTag: packet.requesterTag,
    ...(packet.sipaAddress && { sipaAddress: packet.sipaAddress }),
    ...link,
  }
}

export type RequestLinkRecoverySession = Pick<
  Session,
  "db" | "wallet" | "contractService" | "token" | "network"
> & {
  auth: Pick<RegistrationSeedStores["auth"], "getSecretKey">
  requests: Pick<Requests, "addIfAbsent" | "cancel">
  page: Pick<Page, "platform" | "now">
}

/** A failed read of the chain tries again after a minute, backing off to an hour. */
const BACKOFF = { baseMs: 60_000, maxMs: 3_600_000 }

/**
 * Once per session, saves the published links past the last one read back, as outgoing requests.
 * Handing out a code cancels the one before it, and the chain does not say so: each link found
 * cancels the one this Task saved open before it, in this session or an earlier one. A payment still
 * marks a cancelled one paid. A request this device made stays as it is. A pass whose budget runs
 * out runs again at once.
 */
export function requestLinksRebuild(
  session: RequestLinkRecoverySession,
  keyAt: typeof requestLinkKey = requestLinkKey,
): Task[] {
  const { token } = session
  if (!token) return []
  const rebuild: Task = task("requestLinksRebuild", {
    needs: { wallet: session.wallet, contractService: session.contractService, token },
    after: { historyAtHead: true },
    every: "once",
    backoff: BACKOFF,
    run: async ({ wallet, contractService, token, wake }) => {
      const secret = await session.auth.getSecretKey()
      if (!secret) throw new WalletError("wallet.notReady", "no master secret")
      const cursor = await requestLinkCursor.read(session.db)
      const { found, free } = await scanRequestLinks(
        wallet.node,
        contractService,
        (index) => keyAt(secret, wallet.networkId, index),
        cursor.next,
      )
      const newest = found.at(-1)
      if (!newest) return
      const own = { token: await token.fetchTokenInformation(), networkId: wallet.networkId }
      const { links } = session.page.platform
      const rows = found.flatMap(({ index, key, bytes }): StoredRequest[] => {
        const packet = requestIn(bytes)
        if (!packet) return []
        const link = {
          linkIndex: index,
          shortLink: shortRequestUrl(links, key.seed, session.network),
        }
        return [requestRow(packet, own, link, session.page.now())]
      })
      await session.db.write(async (w) => {
        let { open } = cursor
        for (const row of rows) {
          if (open) await session.requests.cancel(open, row.createdAt, w)
          const { inserted } = await session.requests.addIfAbsent(row, w)
          open = inserted ? row.id : undefined
        }
        requestLinkCursor.put(w, { next: newest.index + 1, open })
      })
      if (free.length === 0) void wake(rebuild)
    },
  })
  return [rebuild]
}
