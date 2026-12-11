// Where the card setup stands, from what the Card System and the user's own Vault say (zkmoney-card system-design §9.1).
// The app keeps no application progress of its own: each open resumes at the first unfinished step.
import type { CardSummary } from "@obsidion/front-core/headless"

export type CardPhase =
  /** Check the jurisdiction, then apply. */
  | "apply"
  /** The provider is reviewing the application. */
  | "pending"
  /** The provider wants more data or documents from the user. */
  | "needsInformation"
  | "declined"
  /** Approved: ask the Card System to issue the card. */
  | "issue"
  /** The provider failed to issue an approved card. It comes when the provider recovers. */
  | "delayed"
  /** The card exists: create the Vault and add the card to it. */
  | "vault"
  /** The Vault holds the card: register it with the Card System. */
  | "register"
  /** Registered and active, with no funds yet. */
  | "fund"
  | "ready"

export interface SetupFacts {
  /** The application status at the provider, or undefined before an application. */
  application: "pending" | "approved" | "declined" | "needs_information" | "finalized" | undefined
  summary: CardSummary | undefined
  /** The user's Vault exists and lists the open card as its active card. */
  vaultHoldsCard: boolean
  /** The Vault's deposited funds plus card credit, in cents. */
  vaultFunds: bigint
}

export function cardPhase(facts: SetupFacts): CardPhase {
  const card = facts.summary?.card ?? null
  if (card === null) {
    if (facts.application === undefined) return "apply"
    if (facts.application === "declined") return "declined"
    if (facts.application === "needs_information") return "needsInformation"
    if (facts.application === "pending") return "pending"
    return "issue"
  }
  if (card.status === "issuing" || facts.summary?.delayed) return "delayed"
  if (!facts.vaultHoldsCard) return "vault"
  if (card.status === "issued" || !facts.summary?.keysLoaded) return "register"
  if (facts.vaultFunds === 0n) return "fund"
  return "ready"
}

/** The three figures of the card screen, in cents (system-design §5.1). */
export interface CardFigures {
  /** Deposited funds in the Vault. The Card System's co-signer says how much of it can leave now. */
  deposited: bigint
  /** Card credit: refunds and chargebacks, for card purchases only. */
  cardCredit: bigint
  /** What the card can spend now: funds and card credit, less each pending authorization. */
  spendable: bigint
}

export function cardFigures(
  vault: { available: bigint; cardCredit: bigint },
  pendingCents: bigint[],
): CardFigures {
  const pending = pendingCents.reduce((sum, cents) => sum + cents, 0n)
  const total = vault.available + vault.cardCredit
  return {
    deposited: vault.available,
    cardCredit: vault.cardCredit,
    spendable: total > pending ? total - pending : 0n,
  }
}

/** The pending purchases in a provider transaction list (Rain shape), in cents. */
export function pendingPurchases(
  transactions: unknown[],
): { id: string; cents: bigint; merchant: string }[] {
  const out: { id: string; cents: bigint; merchant: string }[] = []
  for (const txn of transactions) {
    const t = txn as {
      id?: unknown
      spend?: { status?: unknown; amount?: unknown; merchantName?: unknown }
    }
    if (typeof t.id !== "string" || t.spend?.status !== "pending") continue
    const amount = t.spend.amount
    if (typeof amount !== "number" || amount <= 0) continue
    out.push({
      id: t.id,
      cents: BigInt(amount),
      merchant: typeof t.spend.merchantName === "string" ? t.spend.merchantName : "",
    })
  }
  return out
}
