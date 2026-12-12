/**
 * The card screen (c4-base-1 design). It loads only on `/card` (NFR 39) and only when the build names a Card System
 * (`VITE_CARD_API_URL`). Copy is PROPOSED, not vetted. Each action runs one card flow against the signed-in session.
 */
import { useState } from "react"
import {
  applyForCard,
  type CardProgram,
  cardChainOf,
  cardClientOf,
  completeIndependentWithdrawal,
  ensureCard,
  fundCardVault,
  loadCardProgram,
  requestIndependentWithdrawal,
  setCardLock,
  setUpCardVault,
  withdrawFromCard,
} from "@obsidion/wallet-features/flows/card/cardFlows"
import { useSession } from "../../session/session"

const urls = {
  cardApi: import.meta.env.VITE_CARD_API_URL as string,
  accountApi: import.meta.env.VITE_ACCOUNT_API_URL as string,
}

type View = { lines: string[]; cardId?: string; locked?: boolean; vault?: string }

export function CardScreen() {
  const session = useSession()
  const [view, setView] = useState<View>({ lines: [] })
  const [busy, setBusy] = useState(false)
  const cardSession = {
    auth: session.page.auth,
    urls,
    fetch: globalThis.fetch.bind(globalThis),
    now: () => Date.now(),
  }

  const run =
    (label: string, action: (program: CardProgram) => Promise<Partial<View> | string>) =>
    async () => {
      setBusy(true)
      try {
        const program = await loadCardProgram(cardSession)
        const result = await action(program)
        setView((old) => ({
          ...old,
          ...(typeof result === "string" ? {} : result),
          lines: [...old.lines, `${label}: ${typeof result === "string" ? result : "done"}`],
        }))
      } catch (error) {
        setView((old) => ({
          ...old,
          lines: [...old.lines, `${label}: failed (${(error as Error).message})`],
        }))
      } finally {
        setBusy(false)
      }
    }

  const chain = () => cardChainOf(session)
  const refresh = run("Refresh", async () => {
    const client = await cardClientOf(cardSession)
    const card = (await client.cards()).cards.find(
      (c) => c.status === "active" || c.status === "issuing",
    )
    if (!card?.vault) return { cardId: card?.card_id, locked: card?.user_locked }
    const vault = await client.vault(card.vault)
    return {
      cardId: card.card_id,
      locked: card.user_locked,
      vault: card.vault,
      lines: [
        `Available ${vault.funds.available} cents, held for purchases ${vault.funds.backing}, not final ${vault.funds.notFinal}`,
      ],
    }
  })

  return (
    <section aria-label="Card">
      <h1>Card</h1>
      <p>
        Card {view.cardId ?? "none"}
        {view.locked ? " (locked)" : ""}
        {view.vault ? `, Vault ${view.vault.slice(0, 10)}…` : ""}
      </p>
      <div>
        <button
          type="button"
          disabled={busy}
          onClick={run("Apply", () =>
            applyForCard(cardSession, {
              fields: {},
              kycProofHash: "0xpending-zkpassport",
              accepted: ["esign", "cardholder-agreement", "fee-schedule", "labs-disclosures"],
            }),
          )}
        >
          Apply
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={run("Get card", async () => ({
            cardId: (await ensureCard(cardSession))?.card_id,
          }))}
        >
          Get card
        </button>
        <button
          type="button"
          disabled={busy || !view.cardId}
          onClick={run("Set up Vault", async (program) => ({
            vault: await setUpCardVault(cardSession, await chain(), program, view.cardId ?? ""),
          }))}
        >
          Set up Vault
        </button>
        <button
          type="button"
          disabled={busy || !view.vault}
          onClick={run("Fund 10", async (program) => {
            await fundCardVault(cardSession, await chain(), program, "10")
            return "sent"
          })}
        >
          Fund 10
        </button>
        <button
          type="button"
          disabled={busy || !view.cardId}
          onClick={run(view.locked ? "Unlock" : "Lock", async () => ({
            locked: (await setCardLock(cardSession, view.cardId ?? "", !view.locked)).locked,
          }))}
        >
          {view.locked ? "Unlock" : "Lock"}
        </button>
        <button
          type="button"
          disabled={busy || !view.vault}
          onClick={run("Withdraw 5", async (program) => {
            await withdrawFromCard(cardSession, await chain(), program, 500n)
            return "sent"
          })}
        >
          Withdraw 5
        </button>
        <button
          type="button"
          disabled={busy || !view.vault}
          onClick={run("Request independent withdrawal", async (program) => {
            await requestIndependentWithdrawal(cardSession, await chain(), program, 10n ** 18n, 0)
            return "requested; pays out after 42 days"
          })}
        >
          Independent withdrawal
        </button>
        <button
          type="button"
          disabled={busy || !view.vault}
          onClick={run("Complete independent withdrawal", async (program) => {
            await completeIndependentWithdrawal(cardSession, await chain(), program, 10n ** 18n, 0)
            return "paid to your account"
          })}
        >
          Complete withdrawal
        </button>
        <button type="button" disabled={busy} onClick={refresh}>
          Refresh
        </button>
      </div>
      <ul>
        {view.lines.map((line, i) => (
          <li key={`${i}-${line}`}>{line}</li>
        ))}
      </ul>
    </section>
  )
}
