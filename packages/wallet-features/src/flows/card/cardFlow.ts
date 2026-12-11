// The card screen's flow: it opens a card session with the card auth key, reads the card and its pending purchases
// from the User Gateway, refreshes while the screen shows (NFR "App freshness": 5 s), and runs the card actions.
import { WalletError } from "@obsidion/core/errors"
import {
  type CardGatewayClient,
  type CardSummary,
  clockPasses,
  memoryStore,
  type Page,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import { cardAuthKey, fromBase64Url, signCardChallenge, toBase64Url } from "@obsidion/sdk/card"
import { type CardPhase, cardPhase, pendingPurchases } from "../../card/cardSetup"

export const CARD_REFRESH_MS = 3_000

export interface CardFlowState {
  phase: CardPhase | undefined
  summary: CardSummary | undefined
  pending: { id: string; cents: bigint; merchant: string }[]
  busy: boolean
  /** The last failure. The view shows it through the error catalog. */
  failure: unknown
}

export interface CardFlowDeps {
  client: CardGatewayClient
  /** The account secret, or undefined while zk.money is locked. */
  secretKey: () => Promise<{ toBigInt(): bigint } | undefined>
  /** The OxideAccount, 0x and 40 hex characters. */
  oxideAccount: string
  clock: Pick<Page, "now" | "seconds">
}

export type CardAction = "issue" | "lock" | "unlock" | "replace"

export interface CardFlow {
  state: ReadonlyStore<CardFlowState>
  act(action: CardAction): void
  start(signal: AbortSignal): void
}

export function openCardFlow(deps: CardFlowDeps): CardFlow {
  const state = memoryStore<CardFlowState>({
    phase: undefined,
    summary: undefined,
    pending: [],
    busy: false,
    failure: undefined,
  })
  const { client } = deps

  const signIn = async () => {
    const msk = await deps.secretKey()
    if (msk === undefined) throw new WalletError("account.locked", "card sign-in")
    const key = cardAuthKey(msk.toBigInt())
    const challenge = await client.challenge()
    const signature = signCardChallenge(key, fromBase64Url(challenge))
    await client.openSession(deps.oxideAccount, challenge, toBase64Url(signature))
  }

  const refresh = async () => {
    if (!client.hasSession) await signIn()
    const summary = await client.summary()
    const application = await client.applicationStatus().then(
      (a) => a.status as Parameters<typeof cardPhase>[0]["application"],
      // No application yet: the Gateway refuses the status read.
      (e: unknown) => {
        if (e instanceof WalletError && e.code === "card.refused") return undefined
        throw e
      },
    )
    const pending = summary.card ? pendingPurchases(await client.transactions()) : []
    const card = summary.card
    state.set({
      ...state.get(),
      summary,
      pending,
      phase: cardPhase({
        application,
        summary,
        vaultHoldsCard: card?.vault !== null && card?.vault !== undefined,
        vaultFunds: card?.status === "active" ? 1n : 0n,
      }),
    })
  }

  const attempt = async (work: () => Promise<unknown>) => {
    state.set({ ...state.get(), busy: true, failure: undefined })
    try {
      await work()
      await refresh()
    } catch (failure) {
      state.set({ ...state.get(), failure })
    } finally {
      state.set({ ...state.get(), busy: false })
    }
  }

  const actions: Record<CardAction, () => Promise<unknown>> = {
    issue: () => client.issue(),
    lock: () => client.lock(),
    unlock: () => client.unlock(),
    replace: () => client.replace(),
  }

  return {
    state,
    act(action) {
      void attempt(actions[action])
    },
    start(signal) {
      const poll = async () => {
        while (!signal.aborted) {
          await attempt(async () => {})
          await clockPasses(deps.clock.seconds, deps.clock.now() + CARD_REFRESH_MS, signal)
        }
      }
      void poll()
    },
  }
}
