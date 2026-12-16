import { useState } from "react"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { sandbox } from "@obsidion/wallet-features/card/card.copy"
import { createSimClient, type SimPurchase } from "@obsidion/wallet-features/flows/card/simClient"
import { useCardAction } from "../useCardAction"
import styles from "./CardScreen.module.css"

/**
 * Test events for the provider's simulator: a purchase, a settlement, a refund. It sends no chain
 * call, and it never creates a Vault or a balance: the card tab above still runs the real path.
 */
export function Sandbox({ simUrl, cardId }: { simUrl: string; cardId: string | undefined }) {
  const [token, setToken] = useState("")
  const [cents, setCents] = useState("1250")
  const [merchant, setMerchant] = useState("Test Cafe")
  const [last, setLast] = useState<SimPurchase | undefined>(undefined)
  const [sent, setSent] = useState(false)
  const action = useCardAction()
  const client = createSimClient({ baseUrl: simUrl, token, fetch: (...args) => fetch(...args) })
  const card = cardId ?? ""
  const run = (fn: () => Promise<void>) =>
    void action.run(async () => {
      setSent(false)
      await fn()
      setSent(true)
    })
  return (
    <div className={styles.group} data-testid="card-sandbox">
      <span className={styles.rowTitle}>{sandbox.title}</span>
      <span className={styles.muted}>{sandbox.note}</span>
      <TextField label={sandbox.token} value={token} onChange={setToken} />
      <TextField label={sandbox.amount} value={cents} onChange={setCents} inputMode="numeric" />
      <TextField label={sandbox.merchant} value={merchant} onChange={setMerchant} />
      <div className={styles.actions}>
        <PrimaryGradientButton
          buttonStyle="secondary"
          title={sandbox.purchase}
          onClick={() =>
            run(async () => setLast(await client.purchase(card, Number(cents), merchant)))
          }
        />
        <PrimaryGradientButton
          buttonStyle="secondary"
          title={sandbox.settle}
          onClick={() =>
            run(async () => {
              if (last?.approved) await client.settle(last.txnId)
            })
          }
        />
        <PrimaryGradientButton
          buttonStyle="secondary"
          title={sandbox.refund}
          onClick={() => run(async () => client.refund(card, Number(cents), last?.txnId))}
        />
      </div>
      {last && (
        <span className={styles.muted} data-testid="card-sandbox-result">
          {last.approved ? sandbox.approved : `${sandbox.declined}: ${last.reason ?? ""}`}
        </span>
      )}
      {sent && !action.error && <span className={styles.muted}>{sandbox.sent}</span>}
      {action.error && <span className={styles.error}>{sandbox.failed}</span>}
    </div>
  )
}
