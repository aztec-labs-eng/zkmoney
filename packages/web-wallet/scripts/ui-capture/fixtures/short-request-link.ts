/**
 * A request link's short link as the captures run it: the demo wallet has no prover, so a hand-out
 * publishes through a faked request-link operation instead. The record, the keep-open notice, the
 * leave guard and the bell read it as they read a real publish.
 */
import * as actual from "@obsidion/wallet-features/flows/requests/shortRequestLink"
import {
  WalletError,
  derived,
  memoryStore,
  requestLinkOperationId,
  requestMoney,
  type Store,
} from "@obsidion/front-core/headless"
import { randomLinkKey } from "@obsidion/sdk"
import { runOperation, type RunSession } from "@obsidion/wallet-features/operations/operations"
import { flowCancelled } from "@obsidion/wallet-features/operations/flowCancelled"
import { requestLinkSummary } from "@obsidion/wallet-features/flows/requests/shortRequest"
import type { ShortLink } from "@obsidion/wallet-features/flows/requests/shortLinks"
import { fixtureState, pause } from "./control"
import { TX_HASH } from "./data"
export * from "@obsidion/wallet-features/flows/requests/shortRequestLink"

/** Each request's link, kept across hand-outs as the session's short links keep it. */
const links = new Map<string, Store<ShortLink>>()

export const shortRequestLink: typeof actual.shortRequestLink = (session, request) => {
  if (!fixtureState()) return actual.shortRequestLink(session, request)
  const run = session as typeof session & RunSession
  const link =
    links.get(request.requestId) ?? memoryStore<ShortLink>({ key: randomLinkKey(), status: "idle" })
  links.set(request.requestId, link)
  const view = derived([link.readonly] as const, (shown) =>
    actual.shortRequestView(request, shown, session.page.platform.links, session.network),
  )
  const publish = async () => {
    const state = fixtureState()
    const operationId = requestLinkOperationId(request.requestId)
    try {
      await runOperation(
        run,
        flowCancelled(session.page.platform),
        { operationId, flow: "request-link", summary: requestLinkSummary(requestMoney(request)) },
        async (op) => {
          await run.operations.apply(operationId, { type: "handedOff", at: run.page.now() })
          if (state === "pending") await new Promise<void>(() => {})
          await pause(2400)
          if (state === "post-signing-failure")
            throw new WalletError("tx.failed", "the capture fails this publish")
          await op.sent(TX_HASH)
        },
      )
      link.set({ ...link.get(), status: "ready" })
    } catch {
      link.set({ key: randomLinkKey(), status: "failed" })
    }
  }
  return {
    view,
    publish() {
      const { status } = link.get()
      if (status !== "idle" && status !== "failed") return
      link.set({ ...link.get(), status: "publishing" })
      void publish()
    },
  }
}
