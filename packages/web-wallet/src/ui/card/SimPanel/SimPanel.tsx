import { useState } from "react"
import { PrimaryGradientButton, SectionHeader, TextField } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/card.copy"
import { useCard } from "../CardContext"

/** The test panel. It calls only the provider simulator, which never touches the chain, a vault or a balance. */
export function SimPanel() {
  const { controller, snapshot } = useCard()
  const [amount, setAmount] = useState("1000")
  const [txnId, setTxnId] = useState<string>()
  const cardId = snapshot?.card?.cardId
  if (!cardId || controller.env !== "test") return null
  const sim = async (
    call: (api: NonNullable<Awaited<ReturnType<typeof controller.simulator>>>) => Promise<unknown>,
  ) => {
    const api = await controller.simulator()
    if (api) await call(api)
    controller.refresh()
  }
  return (
    <section>
      <SectionHeader title={copy.test.title} as="h3" />
      <p>{copy.test.lead}</p>
      <TextField label={copy.test.amount} value={amount} onChange={setAmount} inputMode="numeric" />
      <PrimaryGradientButton
        title={copy.test.purchase}
        buttonStyle="secondary"
        onClick={() =>
          void sim(async (api) => {
            const made = await api.authorize({ cardId, amount })
            setTxnId(made.txnId)
          })
        }
      />
      <PrimaryGradientButton
        title={copy.test.settle}
        buttonStyle="secondary"
        isDisabled={!txnId}
        onClick={() => txnId && void sim((api) => api.settle({ txnId }))}
      />
      <PrimaryGradientButton
        title={copy.test.refund}
        buttonStyle="secondary"
        onClick={() =>
          void sim((api) => api.refund({ cardId, ...(txnId ? { txnId } : {}), amount }))
        }
      />
      <PrimaryGradientButton
        title={copy.test.lockProvider}
        buttonStyle="secondary"
        onClick={() => void sim((api) => api.cardStatus({ cardId, status: "locked" }))}
      />
      <PrimaryGradientButton
        title={copy.test.unlockProvider}
        buttonStyle="secondary"
        onClick={() => void sim((api) => api.cardStatus({ cardId, status: "active" }))}
      />
    </section>
  )
}
