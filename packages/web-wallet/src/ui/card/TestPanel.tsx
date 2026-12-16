import { useMemo, useState } from "react"
import { createFakeRainSim } from "@obsidion/front-core"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/card.copy"
import { cardVault, liveCard, usdToCents } from "@obsidion/wallet-features/card/cardView"
import type { CardConfig } from "@obsidion/wallet-features/flows/card/cardConfig"
import type { CardOverview } from "@obsidion/wallet-features/flows/card/cardOverview"
import type { CardController } from "@obsidion/wallet-features/flows/card/CardController"
import styles from "./card.module.css"
import { failureWords } from "./cardText"

/**
 * Test environment only (NFR-40): it makes card-provider events through the simulator's `/sim/*`
 * routes, a purchase, a settlement, a refund or a decline. It never touches L2, a Vault or a balance:
 * the Card System sees the events like the provider's own, and the Vault pays or refunds on chain.
 * The provider's card id comes from the Vault's own card list.
 */
export function TestPanel(props: {
  config: CardConfig
  overview: CardOverview
  controller: CardController
}) {
  const { config, overview, controller } = props
  const sim = useMemo(
    () => createFakeRainSim({ baseUrl: config.fakeRainUrl!, fetch: (...args) => fetch(...args) }),
    [config.fakeRainUrl],
  )
  const vault = cardVault(overview)
  const cards = vault ? overview.chain[vault.address.toLowerCase()]?.cards ?? [] : []
  const [picked, setPicked] = useState<string | undefined>()
  const live = liveCard(overview)
  const providerCard = picked ?? live?.providerCardId ?? cards.at(-1)?.cardId
  const [amount, setAmount] = useState("10.00")
  const [merchant, setMerchant] = useState("Test Merchant")
  const [txn, setTxn] = useState<string | undefined>()
  const [result, setResult] = useState<string>("")
  const cents = usdToCents(amount)
  const run = (label: string, action: () => Promise<unknown>) => {
    setResult(`${label}…`)
    action().then(
      (out) => {
        setResult(`${label}: ${JSON.stringify(out ?? "ok")}`)
        void controller.refresh()
      },
      (error: unknown) => setResult(`${label} failed: ${failureWords(error)}`),
    )
  }
  return (
    <div className={styles.testPanel} data-testid="card-test-panel">
      <strong>{copy.testPanel.title}</strong>
      <span>{copy.testPanel.note}</span>
      <div className={styles.testRow}>
        {cards.map((c) => (
          <button
            key={c.cardId}
            className={styles.chip}
            onClick={() => setPicked(c.cardId)}
            data-testid="card-test-attach"
            aria-pressed={c.cardId === providerCard}
          >
            {copy.testPanel.attach} {c.cardId.slice(0, 8)}
          </button>
        ))}
      </div>
      <TextField
        label={copy.testPanel.amount}
        value={amount}
        onChange={setAmount}
        inputMode="decimal"
      />
      <TextField label={copy.testPanel.merchant} value={merchant} onChange={setMerchant} />
      <div className={styles.testRow}>
        <PrimaryGradientButton
          title={copy.testPanel.purchase}
          buttonStyle="secondary"
          isDisabled={!providerCard || !cents}
          testId="card-test-purchase"
          onClick={() =>
            run("purchase", async () => {
              const out = await sim.purchase({
                cardId: providerCard!,
                cents: Number(cents),
                merchant,
              })
              setTxn(out.txnId)
              return out
            })
          }
        />
        <PrimaryGradientButton
          title={copy.testPanel.settle}
          buttonStyle="secondary"
          isDisabled={!txn}
          testId="card-test-settle"
          onClick={() => run("settle", () => sim.settle({ txnId: txn! }))}
        />
        <PrimaryGradientButton
          title={copy.testPanel.refund}
          buttonStyle="secondary"
          isDisabled={!providerCard || !cents}
          testId="card-test-refund"
          onClick={() =>
            run("refund", async () => {
              const out = await sim.refund({ cardId: providerCard!, cents: Number(cents) })
              setTxn(out.txnId)
              return out
            })
          }
        />
      </div>
      <span data-testid="card-test-result">{result}</span>
    </div>
  )
}
