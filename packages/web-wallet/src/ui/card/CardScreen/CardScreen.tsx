import { GradientToggle, PageHeader, PrimaryGradientButton } from "@obsidion/web-ds"
import { useCard } from "@obsidion/wallet-features/flows/card/useCard"
import type { CardSession } from "@obsidion/wallet-features/flows/card/cardFlow"
import { useState } from "react"
import { useSession } from "../../../session/session"
import copy from "./CardScreen.copy"
import styles from "./CardScreen.module.css"

const usd = (cents: string | bigint) => {
  const c = BigInt(cents)
  return `$${(c / 100n).toLocaleString("en-US")}.${(c % 100n).toString().padStart(2, "0")}`
}
/** Parses "12", "12.3" or "12.34" as integer cents, with no floating point. Anything else is refused. */
const toCents = (text: string): bigint => {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim())
  if (m === null) throw new Error("Enter an amount like 12.34.")
  return BigInt(m[1]!) * 100n + BigInt((m[2] ?? "").padEnd(2, "0"))
}
const cents = (text: string) => {
  try {
    return toCents(text)
  } catch {
    return undefined
  }
}

/** The Card tab (Paper "Card" page, artboard "1 · Card"): spendable, the card, funds, lock, replace, history. */
export default function CardScreen() {
  const session = useSession() as unknown as CardSession
  const card = useCard(session)
  const [amount, setAmount] = useState("")
  const { state } = card

  if (state.phase === "opening") {
    return (
      <Page>
        <p className={styles.sub}>{copy.opening}</p>
      </Page>
    )
  }
  if (state.phase === "error") {
    return (
      <Page>
        <p className={styles.sub}>{state.message}</p>
      </Page>
    )
  }

  const { overview: o, busy, message } = state
  const live = o.cards.find((c) => c.status === "active")
  if (!o.vault || !live) {
    return (
      <Page>
        <div className={styles.panel}>
          <div className={styles.rowTitle}>{copy.getCard}</div>
          <div className={styles.rowSub}>{copy.getCardBody}</div>
          <PrimaryGradientButton
            title={copy.getCard}
            isLoading={busy !== null}
            onClick={() => void card.getCard("zkpassport")}
            testId="card-get"
          />
        </div>
        {message && <p className={styles.sub}>{message}</p>}
      </Page>
    )
  }
  const v = o.vault
  const locked = live.user_locked || live.system_locked || live.provider_locked
  const exitOpen = BigInt(v.exit.recordedAt) > 0n
  return (
    <Page>
      <div className={styles.hero}>
        <div className={styles.sub}>{copy.spendable}</div>
        <div className={styles.amount} data-testid="card-spendable">
          {usd(v.spendable)}
        </div>
        <div className={styles.sub}>
          {copy.held(
            usd(v.pendingPurchases),
            usd(BigInt(v.spendable) + BigInt(v.pendingPurchases)),
          )}
        </div>
        {BigInt(v.cardCredit) > 0n && (
          <div className={styles.sub}>{copy.credit(usd(v.cardCredit))}</div>
        )}
        <div className={styles.card}>
          <div>zk.money</div>
          <div>•••• {live.provider_card_id.slice(-4)}</div>
        </div>
      </div>
      <input
        className={styles.input}
        inputMode="decimal"
        placeholder={copy.amountLabel}
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
      />
      <div className={styles.actions}>
        <PrimaryGradientButton
          title={copy.addFunds}
          leadingIcon="plus"
          isLoading={busy === "Adding funds"}
          isDisabled={!amount}
          onClick={() => void card.addFunds(amount)}
          testId="card-add-funds"
        />
        <PrimaryGradientButton
          title={copy.withdraw}
          buttonStyle="plain"
          isLoading={busy === "Withdrawing"}
          isDisabled={!amount}
          isDimmed={cents(amount) === undefined}
          onClick={() => {
            const c = cents(amount)
            if (c !== undefined) void card.withdraw(c)
          }}
          testId="card-withdraw"
        />
      </div>
      {message && <p className={styles.sub}>{message}</p>}
      <div className={styles.panel}>
        <div className={styles.row}>
          <div className={styles.rowText}>
            <div className={styles.rowTitle}>{locked ? copy.unlock : copy.lock}</div>
            <div className={styles.rowSub}>{copy.lockBody}</div>
          </div>
          <GradientToggle
            isOn={locked}
            ariaLabel={copy.lock}
            onChange={(on: boolean) => void (on ? card.lock() : card.unlock())}
          />
        </div>
        <div className={styles.row}>
          <div className={styles.rowText}>
            <div className={styles.rowTitle}>{copy.replace}</div>
            <div className={styles.rowSub}>{copy.replaceBody}</div>
          </div>
          <PrimaryGradientButton
            title={copy.replace}
            buttonStyle="plain"
            onClick={() => void card.replace()}
          />
        </div>
        <div className={styles.row}>
          <div className={styles.rowText}>
            <div className={styles.rowTitle}>{copy.withdrawIndependent}</div>
            <div className={styles.rowSub}>{copy.withdrawIndependentBody}</div>
          </div>
          {exitOpen ? (
            <PrimaryGradientButton
              title={copy.payOut}
              buttonStyle="plain"
              onClick={() => void card.payOutExit(BigInt(v.exit.amount))}
            />
          ) : (
            <PrimaryGradientButton
              title={copy.withdraw}
              buttonStyle="plain"
              isDisabled={!amount}
              onClick={() => {
                const c = cents(amount)
                if (c !== undefined) void card.requestExit(c)
              }}
            />
          )}
        </div>
      </div>
      <div className={styles.rowTitle}>{copy.transactions}</div>
      <div className={styles.panel}>
        {o.transactions.length === 0 && <div className={styles.rowSub}>{copy.none}</div>}
        {o.transactions.map((t) => {
          const credit = BigInt(t.credited) > 0n
          const declined = t.status.startsWith("auth.declined")
          const shown = credit ? t.credited : BigInt(t.captured) > 0n ? t.captured : t.approved
          return (
            <div key={t.provider_txn_id} className={styles.row}>
              <div className={styles.rowText}>
                <div className={styles.rowTitle}>{t.merchant ?? "Card purchase"}</div>
                <div className={styles.rowSub}>
                  {copy.status[declined ? "declined" : t.status] ?? t.status}
                </div>
              </div>
              <div className={credit ? styles.credit : declined ? styles.declined : undefined}>
                {credit ? "+" : "−"}
                {usd(shown)}
              </div>
            </div>
          )
        })}
        {o.declines.slice(0, 3).map((d) => (
          <div key={`${d.reason}-${d.amount}`} className={styles.row}>
            <div className={styles.rowText}>
              <div className={styles.rowTitle}>{copy.status.declined}</div>
              <div className={styles.rowSub}>{d.text}</div>
            </div>
            <div className={styles.declined}>{usd(d.amount)}</div>
          </div>
        ))}
      </div>
    </Page>
  )
}

function Page({ children }: { children: React.ReactNode }) {
  return (
    <div className={styles.page} data-testid="card">
      <PageHeader title={copy.title} />
      {children}
    </div>
  )
}
