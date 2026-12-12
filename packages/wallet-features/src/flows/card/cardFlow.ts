/**
 * The card section's screen flow: what it reads, and each command a user gives it. Every
 * transaction goes through the Operation layer, so the bell lists it and a reload finds it. The
 * flow holds the Card API client and the chain port, so a test drives it with fakes.
 */
import {
  cardRefusal,
  memoryStore,
  type CardClient,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import { WalletError, bestEffort } from "@obsidion/core/errors"
import type { OperationHandle } from "../../operations/operations"
import type { CardConfig } from "../../card/cardConfig"
import { openDetails, openDetailsSession, type EncryptedDetails } from "../../card/cardDetails"
import {
  parseDollars,
  selectActiveCard,
  selectCardStep,
  units,
  type CardFacts,
  type CardStep,
} from "../../card/cardSetup"
import type { CardChain } from "./cardChain"
import {
  INITIAL_CARD_STATE,
  cardTransition,
  type CardBusy,
  type CardEvent,
  type CardFailure,
  type CardState,
} from "./cardTransition"

/** The Vault the section works on: the account's first. */
export const MAIN_VAULT = 0

type Client = Pick<
  CardClient,
  | "apply"
  | "application"
  | "issueCard"
  | "cards"
  | "lock"
  | "unlock"
  | "details"
  | "config"
  | "register"
  | "vault"
  | "withdraw"
  | "history"
  | "vaults"
>

export interface CardFlowDeps {
  config: CardConfig
  client: Client
  /** Opens the chain port: the first call loads the card code and needs the unlocked account. */
  chain(): Promise<CardChain>
  /** Runs a transaction as one operation of the session. */
  run<T>(summary: string, fn: (op: OperationHandle) => Promise<T>): Promise<T>
  now(): number
  /** Whether the failure is the user closing a passkey prompt. */
  cancelled(err: unknown): boolean
}

/** The applicant's details, as the provider's application takes them. */
export interface Kyc {
  firstName: string
  lastName: string
  birthDate: string
  email: string
  country: string
  address: string
  city: string
  postalCode: string
}

export interface CardFlow {
  state: ReadonlyStore<CardState>
  start(signal: AbortSignal): void
  refresh(): Promise<void>
  apply(kyc: Kyc, accepted: boolean): Promise<void>
  /** The next step of the setup: it gets the card, creates the Vault or registers the card. */
  next(): Promise<void>
  lock(cardId: string): Promise<void>
  unlock(cardId: string): Promise<void>
  fund(amount: string): Promise<void>
  withdrawNow(amount: string): Promise<void>
  requestWithdrawal(amount: string): Promise<void>
  executeWithdrawal(): Promise<void>
  setCaps(perTx: string, perDay: string): Promise<void>
  replaceCard(): Promise<void>
  recover(): Promise<void>
  showDetails(cardId: string): Promise<void>
  hideDetails(): void
  dismiss(): void
}

function failureOf(err: unknown): CardFailure {
  const refusal = cardRefusal(err)
  if (refusal) return { kind: "refused", refusal }
  if (err instanceof WalletError && err.code === "account.locked") return { kind: "locked" }
  return { kind: "other", detail: err instanceof Error ? err.message : String(err) }
}

export function openCardFlow(deps: CardFlowDeps): CardFlow {
  const store = memoryStore<CardState>(INITIAL_CARD_STATE)
  const dispatch = (event: CardEvent) => store.set(cardTransition(store.get(), event))
  let chainOpened: Promise<CardChain> | undefined
  const chain = () => {
    chainOpened ??= deps.chain()
    chainOpened.catch(() => (chainOpened = undefined))
    return chainOpened
  }

  /** Runs one command: busy while it runs, the failure shown if it fails, a user's cancel silent. */
  const command = async (key: CardBusy, body: () => Promise<void>) => {
    if (store.get().busy) return
    dispatch({ type: "busy", key })
    try {
      await body()
      dispatch({ type: "idle" })
    } catch (err) {
      if (deps.cancelled(err)) dispatch({ type: "idle" })
      else dispatch({ type: "failed", failure: failureOf(err) })
    }
  }

  /** A transaction of the main Vault, as an operation that ends when the receipt lands. */
  const transact = (
    summary: string,
    send: (c: CardChain) => Promise<{ txHash: Promise<string>; mined: Promise<unknown> }>,
  ) =>
    deps.run(summary, async (op) => {
      const sent = await send(await chain())
      await op.sent(await sent.txHash)
      await sent.mined
    })

  const readFacts = async (c: CardChain | undefined): Promise<CardFacts> => {
    const application = await deps.client.application().then(
      (a) => a.status,
      (err) => {
        if (cardRefusal(err)?.status === 404) return "none" as const
        throw err
      },
    )
    const cards = application === "approved" ? await deps.client.cards() : []
    const vaultCreated = c ? await c.isCreated(MAIN_VAULT) : false
    return { application, cards, vaultCreated }
  }

  const refresh = async () => {
    dispatch({ type: "loading" })
    try {
      const c = await chain().catch((err: unknown) => {
        // A locked account still shows the application and the cards; the chain waits for the unlock.
        if (err instanceof WalletError && err.code === "account.locked") return undefined
        throw err
      })
      const facts = await readFacts(c)
      if (selectCardStep(facts) !== "ready" || !c) {
        dispatch({ type: "loaded", facts })
        return
      }
      const vault = await c.read(MAIN_VAULT)
      // The Vault API knows the Vault once the Card System registered it: a 404 until then.
      const [figures, history] = await Promise.all([
        bestEffort("unknown", deps.client.vault(vault.address)),
        bestEffort("unknown", deps.client.history(vault.address)),
      ])
      dispatch({ type: "loaded", facts, figures, history, vault })
    } catch {
      dispatch({ type: "loadFailed" })
    }
  }

  const finish = async () => {
    await refresh()
  }

  const activeCard = () => {
    const card = selectActiveCard(store.get().facts.cards)
    if (!card) throw new WalletError("invariant", "the account has no active card")
    return card
  }

  /** Figures the user typed: base units, or a failure on the screen. */
  const amountOf = (text: string): bigint | undefined => {
    const amount = parseDollars(text)
    if (amount === undefined || amount <= 0n) {
      dispatch({ type: "failed", failure: { kind: "amount" } })
      return undefined
    }
    return amount
  }

  const issue = async (replaces?: string) => {
    const c = await chain()
    const generation = store.get().facts.cards.length
    return deps.client.issueCard(await c.requestId(MAIN_VAULT, generation), replaces)
  }

  const register = async (cardId: string) => {
    const c = await chain()
    const managerKey =
      (await bestEffort("unknown", deps.client.config()))?.vaultManagerPublicKey ??
      deps.config.managerKey
    if (!managerKey) throw new WalletError("config.invalid", "no Vault Manager key")
    await deps.client.register(cardId, await c.registration(MAIN_VAULT, managerKey))
  }

  const flow: CardFlow = {
    state: store.readonly,
    start() {
      void refresh()
    },
    refresh,

    apply: (kyc, accepted) =>
      command("apply", async () => {
        if (!accepted) {
          dispatch({ type: "failed", failure: { kind: "consent" } })
          return
        }
        await deps.client.apply({ ...kyc })
        await finish()
      }),

    next: () => {
      const step: CardStep = selectCardStep(store.get().facts)
      switch (step) {
        case "issue":
          return command("issue", async () => {
            await issue()
            await finish()
          })
        case "createVault":
          return command("createVault", async () => {
            const card = activeCard()
            const { perTx, perDay } = deps.config.defaultCaps
            await transact("Card Vault", (c) =>
              c.create(MAIN_VAULT, {
                cardId: card.card_id,
                perTx: BigInt(perTx),
                perDay: BigInt(perDay),
              }),
            )
            await register(card.card_id)
            await finish()
          })
        case "register":
          return command("register", async () => {
            await register(activeCard().card_id)
            await finish()
          })
        default:
          return refresh()
      }
    },

    lock: (cardId) =>
      command("lock", async () => {
        await deps.client.lock(cardId)
        await finish()
      }),
    unlock: (cardId) =>
      command("unlock", async () => {
        await deps.client.unlock(cardId)
        await finish()
      }),

    fund: (text) => {
      const amount = amountOf(text)
      if (amount === undefined) return Promise.resolve()
      return command("fund", async () => {
        await transact(`${units(amount)} to your card`, (c) => c.deposit(MAIN_VAULT, amount))
        await finish()
      })
    },

    withdrawNow: (text) => {
      const amount = amountOf(text)
      if (amount === undefined) return Promise.resolve()
      return command("withdraw", async () => {
        const max = BigInt(deps.config.system.maxNote)
        if (amount > max) {
          dispatch({ type: "failed", failure: { kind: "overNote", max } })
          return
        }
        const vault = store.get().vault
        if (!vault) throw new WalletError("invariant", "the Vault is not loaded")
        const cosign = await deps.client.withdraw(vault.address, amount)
        await transact(`${units(amount)} from your card`, (c) =>
          c.withdrawCosigned(MAIN_VAULT, cosign),
        )
        await finish()
      })
    },

    requestWithdrawal: (text) => {
      const amount = amountOf(text)
      if (amount === undefined) return Promise.resolve()
      return command("request", async () => {
        await transact(`Request ${units(amount)} from your card`, (c) =>
          c.requestWithdrawal(MAIN_VAULT, amount),
        )
        await finish()
      })
    },

    executeWithdrawal: () =>
      command("execute", async () => {
        await transact("Withdrawal from your card", (c) => c.executeWithdrawal(MAIN_VAULT))
        await finish()
      }),

    setCaps: (perTxText, perDayText) => {
      const perTx = amountOf(perTxText)
      const perDay = perTx === undefined ? undefined : amountOf(perDayText)
      if (perTx === undefined || perDay === undefined) return Promise.resolve()
      return command("caps", async () => {
        await transact("Card spending caps", (c) => c.setCaps(MAIN_VAULT, perTx, perDay))
        await finish()
      })
    },

    replaceCard: () =>
      command("replace", async () => {
        const old = activeCard()
        const { cardId } = await issue(old.card_id)
        await transact("Replace your card", (c) => c.replaceCard(MAIN_VAULT, old.card_id, cardId))
        await register(cardId)
        await finish()
      }),

    recover: async () => {
      await command("search", async () => {
        dispatch({ type: "found", vaults: await (await chain()).findVaults() })
      })
    },

    showDetails: async (cardId) => {
      const key = deps.config.providerKey
      if (!key) {
        dispatch({ type: "failed", failure: { kind: "other", detail: "no provider key" } })
        return
      }
      try {
        const session = await openDetailsSession(key)
        const reply = (await deps.client.details(cardId, session.sessionId)) as EncryptedDetails
        dispatch({ type: "secrets", secrets: await openDetails(session, reply) })
      } catch (err) {
        dispatch({ type: "failed", failure: failureOf(err) })
      }
    },
    hideDetails: () => dispatch({ type: "secrets", secrets: undefined }),
    dismiss: () => dispatch({ type: "dismissed" }),
  }
  return flow
}
