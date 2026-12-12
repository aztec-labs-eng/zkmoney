import { useState } from "react"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import type { QueryState, VaultChainState, VaultSummary } from "@obsidion/front-core"
import copy from "@obsidion/wallet-features/card/card.copy"
import { parseTokenAmount } from "@obsidion/wallet-features/card/cardAmount"
import type { CardCommands } from "@obsidion/wallet-features/card/cardCommands"
import { exitStatus } from "@obsidion/wallet-features/card/cardView"
import { useSession } from "../../../session/session"
import { fmt } from "../../../lib/fmt"
import { dollars } from "./dollars"
import { useAction } from "./useAction"
import localCopy from "./CardScreen.copy"
import styles from "./CardScreen.module.css"

function waitWords(seconds: number): string {
  const hours = Math.floor(seconds / 3600)
  if (hours > 0) return fmt(localCopy.wait.hours, { n: String(hours) })
  const minutes = Math.floor(seconds / 60)
  return minutes > 0 ? fmt(localCopy.wait.minutes, { n: String(minutes) }) : localCopy.wait.soon
}

/** The Vault's figures, and the moves of funds: fund, co-signed withdrawal, independent withdrawal. */
export function FundsPanel({
  commands,
  summary,
  chain,
}: {
  commands: CardCommands
  summary: VaultSummary
  chain: QueryState<VaultChainState>
}) {
  const [text, setText] = useState("")
  const { busy, error, run } = useAction()
  const { page } = useSession()
  const amount = parseTokenAmount(text, DEFAULT_DECIMALS)
  const exit =
    chain.status === "ready" ? exitStatus(chain.value, Math.floor(page.now() / 1000)) : undefined
  const { figures } = summary
  const send = (action: (amount: bigint) => Promise<void>) =>
    amount !== undefined && void run(() => action(amount)).then(() => setText(""))
  return (
    <section className={styles.section} data-testid="card-funds">
      <div className={styles.figures}>
        <Figure label={copy.figures.spendable} value={dollars(figures.spendable)} />
        <Figure label={copy.figures.available} value={dollars(figures.available)} />
        <Figure label={copy.figures.credit} value={dollars(figures.credit)} />
      </div>
      {summary.held.map((h) => (
        <p key={h.reason} className={styles.note}>
          {copy.figures.held}: {dollars(h.amount)} · {h.reason}
        </p>
      ))}
      <div className={styles.row}>
        <input
          className={styles.field}
          inputMode="decimal"
          placeholder={copy.amount}
          value={text}
          onChange={(e) => setText(e.target.value)}
          data-testid="card-amount"
        />
      </div>
      {error && <p className={styles.error}>{error}</p>}
      <div className={styles.row}>
        <PrimaryGradientButton
          title={copy.fund.action}
          isLoading={busy}
          isDisabled={amount === undefined}
          onClick={() => send((a) => commands.fund(a))}
          testId="card-fund"
        />
        <PrimaryGradientButton
          title={copy.withdraw.action}
          buttonStyle="secondary"
          isLoading={busy}
          isDisabled={amount === undefined}
          onClick={() => send((a) => commands.withdraw(a))}
          testId="card-withdraw"
        />
      </div>
      <h3 className={styles.title}>{copy.withdraw.independent}</h3>
      {exit ? (
        <>
          <p className={styles.note}>
            {fmt(exit.ready ? copy.withdraw.ready : copy.withdraw.open, {
              amount: dollars(exit.amount.toString()),
              wait: waitWords(exit.remainingSeconds),
            })}
          </p>
          <PrimaryGradientButton
            title={copy.withdraw.complete}
            buttonStyle="secondary"
            isLoading={busy}
            isDisabled={!exit.ready}
            onClick={() => void run(() => commands.completeExit(exit.amount))}
            testId="card-complete-exit"
          />
        </>
      ) : (
        <PrimaryGradientButton
          title={copy.withdraw.request}
          buttonStyle="secondary"
          isLoading={busy}
          isDisabled={amount === undefined}
          onClick={() => send((a) => commands.requestExit(a))}
          testId="card-request-exit"
        />
      )}
    </section>
  )
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.figure}>
      <span className={styles.figureLabel}>{label}</span>
      <span className={styles.figureValue}>{value}</span>
    </div>
  )
}
