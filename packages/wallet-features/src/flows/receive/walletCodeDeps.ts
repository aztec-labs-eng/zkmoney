import { bestEffort } from "@obsidion/core/errors"
import {
  derived,
  isUnfundedSipaDeposit,
  randomCodeRequestId,
  type Page,
  type ReadonlyStore,
  type Requests,
  type Session,
} from "@obsidion/front-core/headless"
import { createAndStoreRequestLink } from "../requests/requestLinkCreation"
import { CODE_ADDRESS_MAX_AGE_MS, receiveCodeId, type CodeDeps } from "../../receive/receiveCode"
import type { SipaAddresses } from "../deposit/sipaAddresses"
import { payDetailsRef, type PayDetailsSession } from "../payDetails/payDetails"
import { registrationOwed, type OpenRegistrationReads } from "../registration/openRegistration"

/** Whom Receive's code is for: the account's name on its network. */
export interface ReceiveOwner {
  tag: string
  networkId: string
  requester?: string
}

/**
 * Whom Receive's code is for, kept current: none before the name is active, and none while the
 * registrations can't be read, so no code is minted for a name whose registration is unknown.
 */
export function receiveOwner(
  session: OpenRegistrationReads,
  networkId: Page["networkId"],
): ReadonlyStore<ReceiveOwner | null> {
  return derived(
    [session.identity, networkId, session.registrations.view, registrationOwed(session)],
    ({ value: identity }, network, { loaded, failed }, owed) =>
      !identity?.handle || !network || !loaded || failed || owed
        ? null
        : { tag: identity.handle, networkId: network, requester: identity.address },
    (a, b) => a?.tag === b?.tag && a?.networkId === b?.networkId && a?.requester === b?.requester,
  )
}

/**
 * What Receive's live code reads and writes in the wallet: its saved code, the next ready address,
 * and the request a code mints, which shows every saved way to pay. Null until the session has its
 * token, SIPA addresses and code store.
 */
export function walletCodeDeps(
  session: Pick<Session, "sipaDeposits" | "receiveCodes" | "token" | "network"> &
    Pick<PayDetailsSession, "auth" | "payDetails"> & {
      sipaAddresses: SipaAddresses | null
      requests: Requests
      page: Pick<Page, "platform" | "now">
    },
  wallet: ReceiveOwner,
): CodeDeps | null {
  const { requests, sipaDeposits, sipaAddresses, receiveCodes, token } = session
  if (!token || !sipaAddresses || !receiveCodes) return null
  const { tag, networkId, requester } = wallet
  return {
    codes: receiveCodes,
    id: receiveCodeId(networkId, tag),
    requester,
    readyAddress: async () =>
      (await bestEffort(
        "receive.addressUnread",
        sipaAddresses.readyAddress(CODE_ADDRESS_MAX_AGE_MS),
      )) ?? null,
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
          payDetails: await payDetailsRef(session),
          ...args,
        },
        requests,
        async (sipa) => (await sipaDeposits.get(sipa))?.origin,
      )
    },
    cancel: (requestId) => requests.cancel(requestId, session.page.now()),
    list: (requestId) => requests.list(requestId),
    paid: async (code) => {
      const saved = (await requests.all()).find((r) => r.id === code.requestId)
      if (saved?.status === "fulfilled") return true
      if (!code.address) return false
      const record = await sipaDeposits.get(code.address)
      return !!record && !isUnfundedSipaDeposit(record)
    },
  }
}
