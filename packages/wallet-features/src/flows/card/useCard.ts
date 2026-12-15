/**
 * The Card tab's hook: opens the card on the session, polls the Card System's overview, and runs each action as one
 * awaited step. Chain steps are real L2 transactions from the user's session.
 */
import { useCallback, useEffect, useRef, useState } from "react"
import {
  applyAndIssue,
  cardOverview,
  fund,
  openCard,
  payOutIndependentWithdrawal,
  replaceCard,
  requestIndependentWithdrawal,
  setUpVault,
  withdrawNow,
  type CardContext,
  type CardOverview,
  type CardSession,
} from "./cardFlow"

export type CardState =
  | { phase: "opening" }
  | { phase: "error"; message: string }
  | { phase: "ready"; overview: CardOverview; busy: string | null; message: string | null }

/** NFR 20: a new purchase shows within 5 s. */
const POLL_MS = 4000

export function useCard(session: CardSession) {
  const [state, setState] = useState<CardState>({ phase: "opening" })
  const ctx = useRef<CardContext | null>(null)

  const refresh = useCallback(async () => {
    if (!ctx.current) return
    const overview = await cardOverview(ctx.current)
    setState((s) =>
      s.phase === "ready"
        ? { ...s, overview }
        : { phase: "ready", overview, busy: null, message: null },
    )
  }, [])

  useEffect(() => {
    const abort = new AbortController()
    openCard(session, abort.signal)
      .then(async (c) => {
        ctx.current = c
        await refresh()
      })
      .catch((e: Error) => setState({ phase: "error", message: e.message }))
    const timer = setInterval(() => void refresh().catch(() => undefined), POLL_MS)
    return () => {
      abort.abort()
      clearInterval(timer)
    }
  }, [session, refresh])

  const run = useCallback(
    async (label: string, step: (c: CardContext) => Promise<unknown>) => {
      const c = ctx.current
      if (!c) return
      setState((s) => (s.phase === "ready" ? { ...s, busy: label, message: null } : s))
      try {
        await step(c)
        await refresh()
        setState((s) => (s.phase === "ready" ? { ...s, busy: null } : s))
      } catch (e) {
        setState((s) =>
          s.phase === "ready" ? { ...s, busy: null, message: (e as Error).message } : s,
        )
      }
    },
    [refresh],
  )

  return {
    state,
    getCard: (kycRef: string) =>
      run("Getting your card", async (c) => {
        const result = await applyAndIssue(c, kycRef)
        if (!result.issued) throw new Error(`Your application is ${result.status}.`)
        await setUpVault(session, c, result.cardId)
      }),
    addFunds: (amount: string) => run("Adding funds", (c) => fund(session, c, amount)),
    withdraw: (cents: bigint) => run("Withdrawing", (c) => withdrawNow(session, c, cents)),
    requestExit: (cents: bigint) =>
      run("Requesting a withdrawal", (c) => requestIndependentWithdrawal(session, c, cents)),
    payOutExit: (cents: bigint) =>
      run("Paying out", (c) => payOutIndependentWithdrawal(session, c, cents)),
    lock: () => run("Locking", (c) => c.api.lock()),
    unlock: () => run("Unlocking", (c) => c.api.unlock()),
    replace: () => run("Replacing the card", (c) => replaceCard(session, c)),
  }
}
