/**
 * The `?demo=card` card ports: an in-memory cardholder service, vaults and identity step, so the
 * Card screens show with no card services. `&card=<state>` picks where the person starts when the
 * page boots. Each port call changes the fake's state as the services
 * would, so a flow runs end to end.
 */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  fixed,
  WalletError,
  type Card,
  type CardApplicationStatus,
  type CardholderService,
  type CardPorts,
  type CardTransactionDetails,
  type CardVaultState,
} from "@obsidion/front-core"

export const DEMO_CARD_STATES = [
  "new",
  "pending",
  "declined",
  "approved",
  "setup",
  "active",
  "empty",
  "locked",
  "cancelled",
  "loading",
  "readFails",
  "lockFails",
] as const
export type DemoCardState = (typeof DEMO_CARD_STATES)[number]

/** The state `&card=` names at boot, else `active`. */
export function demoCardState(): DemoCardState {
  const asked = new URLSearchParams(window.location.search).get("card")
  return DEMO_CARD_STATES.find((s) => s === asked) ?? "active"
}

/** Countries the demo program issues cards in. */
const SUPPORTED = ["MX", "AR", "BR", "CO", "CL", "PE", "GB", "DE", "ES", "FR"]

const OLD_CARD = "3f6c1a52-8a4e-4f0e-9d0b-6f2f3a1b4821"
/** The ID and last 4 of the `n`th card the demo issues: a new card each time, as the provider gives. */
const issued = (n: number) => ({
  cardId: `9b1e7d40-2c5a-4b7f-8e31-${String(n).padStart(12, "0")}`,
  last4: String(9306 + n),
})

/** Whole cents of the wallet token, in its base units. */
const cents = (n: bigint) => n * 10n ** BigInt(DEFAULT_DECIMALS - 2)

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

function transactions(now: number): CardTransactionDetails[] {
  const at = (ago: number) => new Date(now - ago).toISOString()
  return [
    {
      transactionId: "tx-califa",
      state: "pending",
      amount: "37.40",
      currency: "USD",
      date: at(45 * MINUTE),
      merchantName: "Taquería El Califa",
      merchantCategory: "5812 · Restaurants",
      method: "In person · Apple Pay",
      description: "TAQ EL CALIFA CDMX",
    },
    {
      transactionId: "tx-amazon",
      state: "settled",
      amount: "64.99",
      currency: "USD",
      date: at(4 * DAY),
      settledAt: at(2 * DAY),
      merchantName: "Amazon Mexico",
      merchantCategory: "5942 · Book stores",
      method: "Online, mail or phone",
      description: "AMZN MKTP MX",
      merchant: {
        reference: "702-1184023-55",
        order: "#702-1184023",
        address: "Blvd. Manuel Ávila Camacho 40",
        phone: "+52 55 0000 0000",
      },
    },
    {
      transactionId: "tx-uber",
      state: "refunded",
      amount: "12",
      currency: "USD",
      date: at(5 * DAY),
      settledAt: at(5 * DAY),
      merchantName: "Uber",
      merchantCategory: "4121 · Taxicabs and rideshares",
      method: "Online, mail or phone",
      description: "UBER *TRIP REFUND",
    },
    {
      transactionId: "tx-oxxo",
      state: "settled",
      amount: "8.25",
      currency: "USD",
      date: at(7 * DAY),
      settledAt: at(6 * DAY),
      merchantName: "OXXO",
      merchantCategory: "5499 · Convenience stores",
      method: "In person · Contactless",
      description: "OXXO REFORMA",
    },
    {
      transactionId: "tx-spotify",
      state: "declined",
      amount: "5.99",
      currency: "USD",
      date: at(9 * DAY),
      merchantName: "Spotify",
      merchantCategory: "5815 · Digital media",
      method: "Online, mail or phone",
      description: "SPOTIFY P2D9",
    },
  ]
}

const unreachable = (detail: string) => new WalletError("card.unreachable", detail)

/** The demo's card ports, and its stand-in for the provider's decision on an application. */
export interface DemoCard {
  ports: CardPorts
  decide(approved: boolean): void
}

/** The card vault's withdrawal delay: 300 seconds. */
const WITHDRAW_DELAY_MS = 300_000

export function demoCard(state: DemoCardState, { now }: { now: () => number }): DemoCard {
  const approved = !["new", "pending", "declined"].includes(state)
  let application: CardApplicationStatus =
    state === "new" ? "none" : state === "pending" || state === "declined" ? state : "approved"
  let cards: Card[] =
    !approved || state === "approved"
      ? []
      : [
          {
            cardId: OLD_CARD,
            last4: "4821",
            status: state === "cancelled" ? "cancelled" : "active",
            locked: state === "locked",
          },
        ]
  const vaults = new Map<string, CardVaultState>()
  let count = 0
  if (approved && state !== "approved" && state !== "setup") {
    const funded =
      state === "empty"
        ? { available: cents(20_000n), held: 0n }
        : state === "cancelled"
        ? { available: cents(1_200n), held: 0n }
        : { available: cents(41_260n), held: cents(3_740n) }
    vaults.set(OLD_CARD, { set: true, ...funded })
  }
  const history = new Map<string, CardTransactionDetails[]>([
    [OLD_CARD, state === "empty" ? [] : transactions(now())],
  ])
  const never = () => new Promise<never>(() => {})

  const cardOf = (cardId: string) => {
    const card = cards.find((c) => c.cardId === cardId)
    if (!card) throw new WalletError("card.notFound", cardId)
    return card
  }
  const update = (cardId: string, change: Partial<Card>) => {
    cards = cards.map((c) => (c.cardId === cardId ? { ...c, ...change } : c))
    return cardOf(cardId)
  }
  const needsAccount = () => {
    if (application !== "approved") throw new WalletError("card.noCardAccount")
  }

  const cardholder: CardholderService = {
    isEligible: async (country) => SUPPORTED.includes(country),
    joinWaitlist: async () => {},
    apply: async () => {
      if (application === "pending" || application === "approved")
        throw new WalletError("card.applicationExists")
      application = "pending"
    },
    applicationStatus: () => (state === "loading" ? never() : Promise.resolve(application)),
    listCards: async () => {
      needsAccount()
      return cards
    },
    issueCard: async () => {
      needsAccount()
      const active = cards.find((c) => c.status === "active")
      if (active) return active
      const card: Card = { ...issued(++count), status: "active", locked: false }
      cards = [...cards, card]
      history.set(card.cardId, [])
      return card
    },
    listTransactions: async (cardId) => {
      cardOf(cardId)
      if (state === "readFails") throw unreachable("listTransactions")
      return { rows: history.get(cardId) ?? [] }
    },
    readTransaction: async (cardId, transactionId) =>
      history.get(cardOf(cardId).cardId)?.find((t) => t.transactionId === transactionId),
    lock: async (cardId) => {
      if (cardOf(cardId).status === "cancelled") throw new WalletError("card.notAllowed")
      if (state === "lockFails") throw new WalletError("card.providerFailed", "lock")
      return update(cardId, { locked: true })
    },
    unlock: async (cardId) => update(cardId, { locked: false }),
    replace: async (cardId) => {
      if (cardOf(cardId).status !== "active") throw new WalletError("card.notAllowed")
      update(cardId, { status: "cancelled" })
      return cardholder.issueCard()
    },
    vaultGrant: async (cardId, commitment) => ({
      cardId,
      commitment,
      expiresAt: now() + 270_000,
      signature: "0x00",
    }),
    registerVault: async () => "added",
  }

  const ports: CardPorts = {
    cardholder: fixed("cardholder", cardholder),
    identity: fixed("cardIdentity", { proof: async () => ({ demo: true }) }),
    vaults: fixed("cardVaults", {
      read: async (cardId) => {
        cardOf(cardId)
        return vaults.get(cardId) ?? { set: false }
      },
      setUp: async (cardId) => {
        cardOf(cardId)
        if (!vaults.has(cardId)) vaults.set(cardId, { set: true, available: 0n, held: 0n })
      },
      deposit: async (cardId, amount) => {
        const vault = vaults.get(cardId)
        if (!vault?.set) throw new WalletError("card.notFound", cardId)
        vaults.set(cardId, { ...vault, available: vault.available + amount })
      },
      // The vault's two steps: a request, and the move after the delay.
      withdraw: async (cardId, amount) => {
        const vault = vaults.get(cardId)
        if (!vault?.set) throw new WalletError("card.notFound", cardId)
        const { withdrawal, ...funds } = vault
        if (withdrawal?.amount !== amount) {
          vaults.set(cardId, {
            ...funds,
            withdrawal: { amount, withdrawableAt: now() + WITHDRAW_DELAY_MS },
          })
          return
        }
        if (now() < withdrawal.withdrawableAt)
          throw new WalletError(
            "card.withdrawalNotReady",
            new Date(withdrawal.withdrawableAt).toISOString(),
          )
        if (funds.available < amount) throw new WalletError("card.notAllowed")
        vaults.set(cardId, { ...funds, available: funds.available - amount })
      },
    }),
  }
  return {
    ports,
    decide(approved) {
      if (application === "pending") application = approved ? "approved" : "declined"
    },
  }
}
