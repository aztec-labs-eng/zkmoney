import { useState } from "react"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import type { CardInfo } from "@obsidion/card/types"
import copy from "@obsidion/wallet-features/card/card.copy"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { runSandbox, type SandboxAction } from "@obsidion/wallet-features/flows/card/sandboxFlow"
import { errorMessage } from "../../../errors/catalog"
import { PanelHeader } from "../CardScreen/PanelHeader"
import styles from "../CardScreen/CardScreen.module.css"

/**
 * Test mode only. Each button asks the provider simulator to create an event. The panel changes no
 * balance, builds no transaction and calls no Vault: the Card System books the events itself.
 */
export function CardSandbox({
  flow,
  card,
  onClose,
}: {
  flow: CardFlow
  card: CardInfo
  onClose: () => void
}) {
  const [cents, setCents] = useState("500")
  const [txnId, setTxnId] = useState("")
  const [merchant, setMerchant] = useState("Taquería El Califa")
  const [answer, setAnswer] = useState<string | undefined>()
  const [error, setError] = useState<unknown>()
  const send = async (action: SandboxAction) => {
    setError(undefined)
    setAnswer(undefined)
    try {
      const kit = await flow.kit.ready()
      const res = await runSandbox(kit.simulator, action)
      const id = (res as { txnId?: string } | undefined)?.txnId
      if (id) setTxnId(id)
      setAnswer(copy.sandbox.done)
      flow.refresh()
    } catch (e) {
      setError(e)
    }
  }
  const n = Number(cents)
  return (
    <div className={styles.stack} data-testid="card-sandbox">
      <PanelHeader title={copy.sandbox.title} onBack={onClose} />
      <p className={styles.muted}>{copy.sandbox.note}</p>
      <TextField label={copy.sandbox.cents} inputMode="numeric" value={cents} onChange={setCents} />
      <TextField label={copy.sandbox.merchant} value={merchant} onChange={setMerchant} />
      <TextField label={copy.sandbox.txn} value={txnId} onChange={setTxnId} />
      <PrimaryGradientButton
        title={copy.sandbox.authorize}
        onClick={() => void send({ kind: "authorize", cardId: card.cardId, cents: n, merchant })}
      />
      <PrimaryGradientButton
        title={copy.sandbox.settle}
        buttonStyle="secondary"
        isDisabled={!txnId}
        onClick={() => void send({ kind: "settle", txnId })}
      />
      <PrimaryGradientButton
        title={copy.sandbox.refund}
        buttonStyle="secondary"
        onClick={() =>
          void send({ kind: "refund", cardId: card.cardId, cents: n, txnId: txnId || undefined })
        }
      />
      <PrimaryGradientButton
        title={copy.sandbox.reverse}
        buttonStyle="secondary"
        isDisabled={!txnId}
        onClick={() => void send({ kind: "reverse", txnId })}
      />
      <PrimaryGradientButton
        title={copy.sandbox.attach}
        buttonStyle="secondary"
        onClick={() => void send({ kind: "attach", cardId: card.cardId })}
      />
      {answer && <p>{answer}</p>}
      {error !== undefined && (
        <p className={styles.error} role="alert">
          {errorMessage(error)}
        </p>
      )}
    </div>
  )
}
