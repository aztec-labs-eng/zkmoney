import { useState } from "react"
import { InfoBox, PrimaryGradientButton } from "@obsidion/web-ds"
import { parseDollars, SandboxApi, type SandboxAction, type Transaction } from "@obsidion/card"
import copy from "./CardScreen.copy"
import styles from "./CardScreen.module.css"
import { cardErrorText } from "./errorText"
import { useAction } from "./useAction"
import type { CardEnv } from "./cardEnv"

/**
 * Dev and local targets only. It calls the fake provider's sandbox API to make provider events. It never
 * touches the chain, a vault or a balance.
 */
export function SandboxPanel({
  env,
  cardId,
  txns,
  onDone,
}: {
  env: CardEnv
  cardId: string
  txns: Transaction[]
  onDone: () => Promise<void>
}) {
  const action = useAction()
  const [amount, setAmount] = useState("5.00")
  const [sent, setSent] = useState(false)
  if (!env.sandboxUrl) return null
  const sandbox = new SandboxApi({ baseUrl: env.sandboxUrl, apiKey: env.sandboxKey })
  const cents = parseDollars(amount)
  const last = txns[0]
  const send = (build: (cents: string) => SandboxAction | undefined) =>
    void action.run(async () => {
      const a = build(String(cents ?? 0n))
      if (!a) return
      await sandbox.run(a)
      setSent(true)
      await onDone()
    })
  return (
    <div className={styles.stack} data-testid="card-sandbox">
      <h3>{copy.sandbox.title}</h3>
      <span className={styles.muted}>{copy.sandbox.note}</span>
      <label className={styles.field}>
        {copy.sandbox.amount}
        <input
          className={styles.input}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </label>
      {action.error !== undefined && <InfoBox tone="alert">{cardErrorText(action.error)}</InfoBox>}
      {sent && <span className={styles.muted}>{copy.sandbox.sent}</span>}
      <div className={styles.actions}>
        <PrimaryGradientButton
          title={copy.sandbox.authorize}
          buttonStyle="secondary"
          isDisabled={cents === undefined}
          onClick={() => send((c) => ({ op: "authorize", cardId, amountCents: c, mcc: "5812" }))}
        />
        <PrimaryGradientButton
          title={copy.sandbox.clear}
          buttonStyle="secondary"
          isDisabled={!last || cents === undefined}
          onClick={() =>
            send((c) => (last ? { op: "clear", txnId: last.txnId, amountCents: c } : undefined))
          }
        />
      </div>
      <div className={styles.actions}>
        <PrimaryGradientButton
          title={copy.sandbox.refund}
          buttonStyle="secondary"
          isDisabled={cents === undefined}
          onClick={() =>
            send((c) => ({ op: "refund", cardId, amountCents: c, txnId: last?.txnId }))
          }
        />
        <PrimaryGradientButton
          title={copy.sandbox.reverse}
          buttonStyle="secondary"
          isDisabled={!last}
          onClick={() => send(() => (last ? { op: "reverse", txnId: last.txnId } : undefined))}
        />
      </div>
      <div className={styles.actions}>
        <PrimaryGradientButton
          title={copy.sandbox.expire}
          buttonStyle="secondary"
          isDisabled={!last}
          onClick={() => send(() => (last ? { op: "expire", txnId: last.txnId } : undefined))}
        />
        <PrimaryGradientButton
          title={copy.sandbox.forceCapture}
          buttonStyle="secondary"
          isDisabled={cents === undefined}
          onClick={() => send((c) => ({ op: "force-capture", cardId, amountCents: c }))}
        />
      </div>
    </div>
  )
}
