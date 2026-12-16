import { useState } from "react"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { sandbox } from "@obsidion/wallet-features/card/card.copy"
import { createSimClient, type SimEvent } from "@obsidion/wallet-features/flows/card/simClient"
import { useCardAction } from "../useCardAction"
import styles from "./CardScreen.module.css"

/**
 * Test events for the provider's simulator: a purchase, a settlement, a refund, a test card. It
 * sends no chain call, and it never creates a Vault or a balance: the card tab above still runs
 * the real path.
 */
export function Sandbox({ simUrl, cardId }: { simUrl: string; cardId: string | undefined }) {
  const [cents, setCents] = useState("1250")
  const [merchant, setMerchant] = useState("Test Cafe")
  const [sent, setSent] = useState(false)
  const action = useCardAction()
  const client = createSimClient({ baseUrl: simUrl, fetch: (...args) => fetch(...args) })
  const send = (event: SimEvent) =>
    void action.run(async () => {
      await client.send(event, { cardId: cardId ?? "", amount: Number(cents), merchant })
      setSent(true)
    })
  return (
    <div className={styles.group} data-testid="card-sandbox">
      <span className={styles.rowTitle}>{sandbox.title}</span>
      <span className={styles.muted}>{sandbox.note}</span>
      <TextField label={sandbox.amount} value={cents} onChange={setCents} inputMode="numeric" />
      <TextField label={sandbox.merchant} value={merchant} onChange={setMerchant} />
      <div className={styles.actions}>
        <PrimaryGradientButton
          buttonStyle="secondary"
          title={sandbox.purchase}
          onClick={() => send("purchase")}
        />
        <PrimaryGradientButton
          buttonStyle="secondary"
          title={sandbox.settle}
          onClick={() => send("settle")}
        />
        <PrimaryGradientButton
          buttonStyle="secondary"
          title={sandbox.refund}
          onClick={() => send("refund")}
        />
      </div>
      <PrimaryGradientButton
        buttonStyle="plain"
        title={sandbox.attach}
        onClick={() => send("attach-card")}
      />
      {sent && !action.error && <span className={styles.muted}>{sandbox.sent}</span>}
      {action.error && <span className={styles.error}>{sandbox.failed}</span>}
    </div>
  )
}
