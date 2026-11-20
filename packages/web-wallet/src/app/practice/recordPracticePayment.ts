import { DEFAULT_DECIMALS, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { loadRecords } from "@obsidion/front-core"
import type { Session } from "../../session/session"
import { adjustPracticeBalance } from "./adjustPracticeBalance"
import { practiceRecordId } from "./practiceRecordId"

export async function recordPracticePayment(
  session: Session,
  payment: {
    mode: "send" | "request"
    atomic: bigint
    tag: string
    address: string
    note: string
    requestId?: string
  },
) {
  const { mode, atomic, tag, address, note, requestId } = payment
  const token = session.balances.view.get().token
  if (session.namespace.id !== "practice" || !session.balanceStore || !token || atomic <= 0n)
    throw new WalletError("wallet.notReady", "Practice balance unavailable")
  const id = practiceRecordId()
  const at = session.page.now()
  const networkId = session.page.networkId.get() ?? session.network
  if (mode === "request") {
    await session.requests.add({
      id,
      contactTag: tag,
      direction: "outgoing",
      kind: "contact",
      status: "pending",
      asset: WALLET_TOKEN_SYMBOL,
      amountAtomic: String(atomic),
      tokenAddress: token,
      tokenDecimals: DEFAULT_DECIMALS,
      createdAt: at,
      note,
      networkId,
    })
    return
  }
  await Promise.all([session.balanceStore.ready, session.transfers.ready, session.requests.ready])
  await session.db.write(async (w) => {
    if (requestId) {
      const request = await session.requests.get(requestId, w)
      const prior = await loadRecords(session.transfers.where("request", requestId.toLowerCase()))
      if (
        request?.status !== "pending" ||
        request.direction !== "incoming" ||
        request.contactTag !== tag ||
        prior.some((tx) => tx.action === "send" && tx.status !== "failed")
      )
        throw new WalletError("wallet.notReady", "Practice request unavailable")
    }
    await adjustPracticeBalance(session, token, -atomic, at, w)
    const { inserted } = await session.transfers.record(
      {
        id,
        txHash: id,
        timestamp: at,
        networkId,
        status: "success",
        action: "send",
        amountAtomic: atomic,
        to: address,
        toTag: tag,
        memo: note,
        requestId,
        token: {
          address: token,
          symbol: WALLET_TOKEN_SYMBOL,
          name: WALLET_TOKEN_SYMBOL,
          decimals: DEFAULT_DECIMALS,
          price: 1,
          logo: "",
        },
      },
      undefined,
      w,
    )
    if (!inserted) throw new WalletError("invariant", "Practice payment already recorded")
  })
}
