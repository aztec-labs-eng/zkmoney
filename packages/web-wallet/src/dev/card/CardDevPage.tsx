/**
 * `/dev/card`, in a build with `VITE_CARD_SANDBOX=true`: the card flows as plain steps, for a sandbox started with `SANDBOX_CARD=1`. Each button runs
 * one step of `cardSandbox.ts` and writes its answer to the log. The page keeps nothing: the cards come from the
 * cardholder API, and the vault of a card comes from the account secret and the card ID.
 */
import { useRef, useState, type ReactNode } from "react"
import { WalletError } from "@obsidion/core/errors"
import { useStore } from "@obsidion/front-core/react"
import { usdAtomicFloor, usdFromCents } from "@obsidion/wallet-features/format"
import type { Card, CardTransactionRow, VaultBalances } from "@zkmoney-card/wallet"
import { fmt } from "../../lib/fmt"
import { useSession } from "../../session/session"
import {
  cardSandboxEnv,
  centsToUnits,
  openCardSandbox,
  SANDBOX_COUNTRY,
  type CardSandbox,
  type CardSandboxEnv,
} from "./cardSandbox"
import copy from "./CardDevPage.copy"
import styles from "./CardDevPage.module.css"

/** Whole cents of a typed dollar amount. Throws for anything but a positive amount. */
function centsOf(dollars: string): number {
  const cents = Math.round(Number(dollars) * 100)
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    throw new WalletError("unknown", `"${dollars}" is not a dollar amount`)
  }
  return cents
}

export function CardDevPage() {
  const env = cardSandboxEnv()
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.titleRow}>
          <h1 className={styles.title}>{copy.title}</h1>
          <span className={styles.badge}>{copy.badge}</span>
        </div>
        <p className={styles.hint}>{env ? copy.hint : copy.noEnv}</p>
      </header>
      {env && <CardSteps env={env} />}
    </div>
  )
}

type Work = (sandbox: CardSandbox) => Promise<string | void>

function CardSteps({ env }: { env: CardSandboxEnv }) {
  const session = useSession()
  const primary = useStore(session.balances.view).main
  const opened = useRef<Promise<CardSandbox> | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [log, setLog] = useState<{ text: string; failed?: boolean }[]>([])
  const [account, setAccount] = useState<string>()
  const [cards, setCards] = useState<Card[]>([])
  const [cardId, setCardId] = useState<string>()
  const [vault, setVault] = useState<{ address: string; balances?: VaultBalances }>()
  const [rows, setRows] = useState<CardTransactionRow[]>()
  const [depositDollars, setDepositDollars] = useState("200")
  const [purchaseDollars, setPurchaseDollars] = useState("40")

  const card = cards.find((entry) => entry.cardId === cardId)
  const say = (text: string, failed?: boolean) => setLog((lines) => [{ text, failed }, ...lines])

  /** Runs one step on the opened sandbox, and logs its answer or its failure. */
  const run = (label: string, work: Work) => {
    setBusy(true)
    const opening = (opened.current ??= openCardSandbox(session, env))
    // A failed open is tried again by the next step.
    opening.catch(() => {
      if (opened.current === opening) opened.current = undefined
    })
    void opening
      .then((sandbox) => {
        setAccount(sandbox.cardholder)
        return work(sandbox)
      })
      .then(
        (line) => {
          if (line) say(line)
        },
        (error: unknown) =>
          say(
            fmt(copy.failed, {
              step: label,
              message: error instanceof Error ? error.message : String(error),
            }),
            true,
          ),
      )
      .finally(() => setBusy(false))
  }

  /** Puts a card in use. The vault and the transactions on the page belong to the card before it. */
  const select = (id: string | undefined) => {
    if (id === cardId) return
    setCardId(id)
    setVault(undefined)
    setRows(undefined)
  }
  /** Keeps the cards. Selects `prefer`, or the active card unless a listed card is selected. */
  const keep = (listed: Card[], prefer?: string) => {
    setCards(listed)
    const active = listed.find((entry) => entry.status === "active")
    if (prefer) select(prefer)
    else if (!listed.some((entry) => entry.cardId === cardId)) select((active ?? listed[0])?.cardId)
  }

  const step = (label: string, work: Work) => (
    <button
      type="button"
      className={styles.button}
      disabled={busy}
      onClick={() => run(label, work)}
    >
      {label}
    </button>
  )
  /** A step that needs the selected card. */
  const cardStep = (
    label: string,
    work: (sandbox: CardSandbox, selected: Card) => Promise<string | void>,
  ) => card && step(label, (sandbox) => work(sandbox, card))

  const readBalances = async (sandbox: CardSandbox, selected: Card) => {
    setVault({
      address: await sandbox.vaultAddress(selected),
      balances: await sandbox.balances(selected),
    })
  }
  const usd = (cents: number) => usdFromCents(BigInt(cents))

  return (
    <>
      <div className={styles.facts}>
        <div className={styles.fact}>
          <span className={styles.factLabel}>{copy.account}</span>
          <span className={styles.mono}>{account ?? copy.unknown}</span>
        </div>
        <div className={styles.fact}>
          <span className={styles.factLabel}>{copy.primary}</span>
          <span className={styles.factValue}>
            {primary ? usdAtomicFloor(primary.atomic) : copy.unknown}
          </span>
        </div>
      </div>

      <Section title={copy.section.apply}>
        <div className={styles.row}>
          {step(fmt(copy.eligibility, { country: SANDBOX_COUNTRY }), async (sandbox) =>
            fmt(copy.done.eligible, {
              country: SANDBOX_COUNTRY,
              supported: String(await sandbox.isEligible()),
            }),
          )}
          {step(copy.apply, async (sandbox) =>
            fmt(copy.done.application, { status: await sandbox.apply() }),
          )}
          {step(copy.approve, async (sandbox) =>
            fmt(copy.done.decided, { status: String((await sandbox.decide(true)).status) }),
          )}
          {step(copy.decline, async (sandbox) =>
            fmt(copy.done.decided, { status: String((await sandbox.decide(false)).status) }),
          )}
          {step(copy.status, async (sandbox) =>
            fmt(copy.done.application, { status: await sandbox.applicationStatus() }),
          )}
        </div>
      </Section>

      <Section title={copy.section.card}>
        <div className={styles.row}>
          {step(copy.issue, async (sandbox) => {
            const issued = await sandbox.issueCard()
            keep(await sandbox.listCards(), issued.cardId)
            return fmt(copy.done.card, issued)
          })}
          {step(copy.cards, async (sandbox) => {
            const listed = await sandbox.listCards()
            keep(listed)
            return fmt(copy.done.cards, { count: listed.length })
          })}
          {cardStep(copy.lock, async (sandbox, selected) => {
            const changed = await sandbox.lock(selected)
            keep(await sandbox.listCards())
            return fmt(changed.locked ? copy.done.locked : copy.done.unlocked, changed)
          })}
          {cardStep(copy.replace, async (sandbox, selected) => {
            const issued = await sandbox.replace(selected)
            keep(await sandbox.listCards(), issued.cardId)
            return fmt(copy.done.card, issued)
          })}
        </div>
        {cards.length === 0 && <p className={styles.note}>{copy.noCard}</p>}
        {cards.length > 0 && (
          <ul className={styles.list}>
            {cards.map((entry) => (
              <li
                key={entry.cardId}
                className={`${styles.item} ${entry.cardId === cardId ? styles.itemSelected : ""}`}
              >
                {fmt(copy.cardRow, { ...entry, locked: entry.locked ? copy.locked : "" })}
                <button
                  type="button"
                  className={styles.button}
                  disabled={busy || entry.cardId === cardId}
                  onClick={() => select(entry.cardId)}
                >
                  {entry.cardId === cardId ? copy.inUse : copy.use}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={copy.section.vault}>
        <div className={styles.row}>
          {cardStep(copy.deploy, async (sandbox, selected) =>
            fmt(copy.done.deployed, { txHash: await sandbox.deployVault(selected) }),
          )}
          {cardStep(copy.register, async (sandbox, selected) =>
            fmt(copy.done.registered, { result: await sandbox.registerVault(selected) }),
          )}
          <label className={styles.amount}>
            {copy.depositLabel}
            <input
              aria-label={copy.depositAmount}
              inputMode="decimal"
              value={depositDollars}
              onChange={(event) => setDepositDollars(event.target.value)}
            />
          </label>
          {cardStep(copy.deposit, async (sandbox, selected) => {
            const cents = centsOf(depositDollars)
            const txHash = await sandbox.deposit(selected, centsToUnits(cents))
            await readBalances(sandbox, selected)
            return fmt(copy.done.deposited, { txHash })
          })}
          {cardStep(copy.balances, readBalances)}
        </div>
        {vault && (
          <p className={styles.note}>
            {fmt(copy.vault, { address: vault.address })}
            <br />
            {vault.balances && (
              <strong>
                {fmt(copy.vaultBalances, {
                  available: usdAtomicFloor(vault.balances.available),
                  held: usdAtomicFloor(vault.balances.held),
                  refunds: usdAtomicFloor(vault.balances.unusedRefunds),
                })}
              </strong>
            )}
          </p>
        )}
      </Section>

      <Section title={copy.section.spend}>
        <div className={styles.row}>
          <label className={styles.amount}>
            {copy.purchaseLabel}
            <input
              aria-label={copy.purchaseAmount}
              inputMode="decimal"
              value={purchaseDollars}
              onChange={(event) => setPurchaseDollars(event.target.value)}
            />
          </label>
          {cardStep(copy.authorize, async (sandbox, selected) => {
            const cents = centsOf(purchaseDollars)
            const answer = await sandbox.authorize(selected, cents)
            const transactionId = String(answer.transactionId)
            setRows(await sandbox.transactions(selected))
            return fmt(copy.done.authorized, {
              amount: usd(cents),
              outcome: String(answer.outcome),
              transactionId,
            })
          })}
          {cardStep(copy.transactions, async (sandbox, selected) => {
            setRows(await sandbox.transactions(selected))
          })}
        </div>
        {rows?.length === 0 && <p className={styles.note}>{copy.noTransactions}</p>}
        {rows && rows.length > 0 && (
          <ul className={styles.list}>
            {rows.map((row) => (
              <li key={row.transactionId} className={styles.item}>
                <span>
                  {fmt(copy.transactionRow, {
                    ...row,
                    merchant: row.merchantName ?? copy.noMerchant,
                  })}
                  <br />
                  <span className={styles.mono}>{row.transactionId}</span>
                </span>
                <span className={styles.row}>
                  {row.state === "pending" &&
                    cardStep(copy.settle, async (sandbox, selected) => {
                      const cents = centsOf(row.amount)
                      await sandbox.settle(row.transactionId, cents)
                      setRows(await sandbox.transactions(selected))
                      return fmt(copy.done.settled, {
                        amount: usd(cents),
                        transactionId: row.transactionId,
                      })
                    })}
                  {row.state === "settled" &&
                    cardStep(copy.refund, async (sandbox, selected) => {
                      const cents = centsOf(row.amount)
                      await sandbox.refund(row.transactionId, cents)
                      setRows(await sandbox.transactions(selected))
                      return fmt(copy.done.refunded, {
                        amount: usd(cents),
                        transactionId: row.transactionId,
                      })
                    })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <section className={styles.panel}>
        <div className={styles.logHead}>
          <h2 className={styles.panelTitle}>{copy.section.log}</h2>
          {busy && <span className={styles.working}>{copy.working}</span>}
        </div>
        {log.length === 0 && <p className={styles.note}>{copy.noSteps}</p>}
        <ol reversed className={styles.log}>
          {log.map((line, index) => (
            <li key={log.length - index} className={line.failed ? styles.failed : undefined}>
              {line.text}
            </li>
          ))}
        </ol>
      </section>
    </>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={styles.panel}>
      <h2 className={styles.panelTitle}>{title}</h2>
      {children}
    </section>
  )
}
