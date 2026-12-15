import { memoryStore, service, type Service } from "@obsidion/front-core/headless"
import type { Application, CardInfo, HistoryItem, VaultView } from "@obsidion/card/types"
import type { VaultArtifactSource } from "@obsidion/card/vaultClient"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { CardNotice } from "@obsidion/front-core/headless"
import { cardUiTransition, initialCardUi, type CardUiEvent } from "../../card/cardUi"
import type { CardConfig } from "../../card/cardConfig"
import { openCardKit, type CardKit } from "./cardKit"
import type { CardRunSession } from "./vaultRunner"
import { amountToBase } from "../../card/amount"
import {
  applyForCard,
  completeExit,
  createCard,
  fundVault,
  recoverVaults,
  replaceCard,
  requestExit,
  revealCard,
  saveCaps,
  withdrawFast,
} from "./cardFlows"

const RETRY = { baseMs: 4_000, maxMs: 60_000 }
const POLL_MS = 6_000

export interface CardFlowDeps {
  session: CardRunSession
  config: CardConfig
  artifact: VaultArtifactSource
}

/**
 * A 404 says the account has nothing there yet. A 401 says the card auth key is not bound yet: the
 * account has not applied on this address, and applying binds it.
 */
const missing = (e: unknown) =>
  e instanceof WalletError && (e.data?.status === "404" || e.data?.status === "401")

/** A route that answers 404 before the account has anything there reads as nothing. */
async function orNothing<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read
  } catch (e) {
    if (missing(e)) return null
    throw e
  }
}

/**
 * The Card tab's flow, built once per mount: the kit's service over the session's wallet, account
 * and contracts, the card-api's reads as Queries, the tab's own state, and the commands a screen
 * calls. Every command reports through `ui`; a transaction runs as an Operation in the flows.
 */
export function openCardFlow({ session, config, artifact }: CardFlowDeps) {
  const wallet = session.wallet
  const account = session.account
  if (!account) throw new WalletError("wallet.notReady", "no account session")
  const kit: Service<CardKit> = service(
    "cardKit",
    { from: [wallet, account, session.contractService], retry: RETRY },
    (_inputs, signal) => openCardKit(session, config, artifact, signal),
  )
  const needs = { kit }
  const q = session.page.query
  const application = q<[], Application | null, typeof needs>("cardApplication", {
    needs,
    poll: POLL_MS,
    load: (_signal, { kit }) => orNothing(kit.client.application()),
  })()
  const cards = q<[], CardInfo[], typeof needs>("cardCards", {
    needs,
    poll: POLL_MS,
    load: async (_signal, { kit }) => (await orNothing(kit.client.cards())) ?? [],
  })()
  const vault = q<[], VaultView | null, typeof needs>("cardVault", {
    needs,
    poll: POLL_MS,
    load: (_signal, { kit }) => orNothing(kit.client.vault()),
  })()
  const history = q<[], HistoryItem[], typeof needs>("cardHistory", {
    needs,
    poll: POLL_MS,
    load: async (_signal, { kit }) => (await orNothing(kit.client.history())) ?? [],
  })()

  const state = memoryStore(initialCardUi)
  const dispatch = (event: CardUiEvent) => state.set(cardUiTransition(state.get(), event))
  const refresh = () => {
    application.refresh()
    cards.refresh()
    vault.refresh()
    history.refresh()
  }

  /** Runs a command: begins it, reports a failure as the error, and reads the card-api again. */
  async function command(
    busy: NonNullable<ReturnType<typeof state.get>["busy"]>,
    run: (kit: CardKit) => Promise<void>,
    done?: NonNullable<ReturnType<typeof state.get>["done"]>,
  ) {
    dispatch({ type: "begin", busy })
    try {
      await run(await kit.ready())
      if (done) dispatch({ type: "done", done })
      else dispatch({ type: "close" })
    } catch (error) {
      dispatch({ type: "failed", error })
    } finally {
      refresh()
    }
  }

  return {
    kit,
    application,
    cards,
    vault,
    history,
    state: state.readonly,
    dispatch,
    /**
     * While the tab is open, a decision, a provider lock, a shortfall or a ready withdrawal goes to
     * the bell as one notice each. The bell keeps the first word of a notice and rings it once.
     */
    start(signal: AbortSignal) {
      const notice = (n: CardNotice, ref?: string) =>
        void bestEffort(
          "unknown",
          session.notifications.record({
            id: `card:${n}${ref ? `:${ref}` : ""}`,
            at: session.page.now(),
            kind: "cardNotice",
            data: { notice: n, ref },
          }),
        )
      const offs = [
        application.subscribe(() => {
          const s = application.get()
          const status = s.status === "ready" ? s.value?.status : undefined
          if (status === "approved") notice("applicationApproved")
          if (status === "declined") notice("applicationDeclined")
        }),
        cards.subscribe(() => {
          const s = cards.get()
          if (s.status !== "ready") return
          for (const c of s.value) if (c.providerLocked) notice("cardLocked", c.cardId)
        }),
        vault.subscribe(() => {
          const s = vault.get()
          const v = s.status === "ready" ? s.value : undefined
          if (!v) return
          if (BigInt(v.shortfall) > 0n) notice("shortfall", v.shortfall)
          if (v.exit && session.page.now() >= v.exit.completableAt * 1000)
            notice("withdrawalReady", String(v.exit.completableAt))
        }),
      ]
      signal.addEventListener("abort", () => offs.forEach((off) => off()))
    },
    chooseCountry: (country: string | undefined) => dispatch({ type: "country", country }),
    checkCountry: () => dispatch({ type: "checked", offered: config.countries }),
    /** The zkPassport hand-off is a stub that stands in for the SDK's proof (see `stubKycProof`). */
    begin: () => dispatch({ type: "start" }),
    verifyIdentity: () => dispatch({ type: "verified" }),
    apply: (input: { email: string; phone: string }) =>
      command("apply", async (k) => void (await applyForCard(k, input)), "applied"),
    setup: (keep: boolean) =>
      command("setup", (k) => createCard(k, { keep }, (step) => dispatch({ type: "step", step }))),
    lock: (cardId: string, locked: boolean) =>
      command(
        "lock",
        async (k) => void (locked ? await k.client.lock(cardId) : await k.client.unlock(cardId)),
      ),
    replace: (cardId: string) =>
      command("replace", async (k) => void (await replaceCard(k, cardId)), "replaced"),
    fund: (display: string) =>
      command("fund", async (k) => void (await fundVault(k, display)), "funded"),
    withdraw: (display: string) =>
      command(
        "withdraw",
        async (k) => {
          const base = amountToBase(display, k.decimals)
          if (base === undefined) throw new WalletError("card.refused", "amount")
          await withdrawFast(k, base)
        },
        "withdrawn",
      ),
    requestExit: (display: string) =>
      command(
        "withdraw",
        async (k) => {
          const base = amountToBase(display, k.decimals)
          if (base === undefined) throw new WalletError("card.refused", "amount")
          await requestExit(k, base)
        },
        "exitRequested",
      ),
    completeExit: (amountBase: bigint) =>
      command("withdraw", async (k) => void (await completeExit(k, amountBase)), "exitCompleted"),
    saveCaps: (perTxn: string, perDay: string) =>
      command(
        "caps",
        async (k) => {
          const a = amountToBase(perTxn, k.decimals)
          const b = amountToBase(perDay, k.decimals)
          if (a === undefined || b === undefined) throw new WalletError("card.refused", "caps")
          await saveCaps(k, a, b)
        },
        "capsSaved",
      ),
    async reveal(cardId: string) {
      dispatch({ type: "begin", busy: "reveal" })
      try {
        dispatch({ type: "revealed", card: await revealCard(await kit.ready(), cardId) })
      } catch (error) {
        dispatch({ type: "failed", error })
      }
    },
    hideDetails: () => dispatch({ type: "hide" }),
    findVaults: () => command("find", async (k) => void (await recoverVaults(k)), undefined),
    refresh,
  }
}

export type CardFlow = ReturnType<typeof openCardFlow>
