import { PrimaryGradientButton } from "@obsidion/web-ds"
import { useMemo } from "react"
import type { CardController, CardViewState } from "../../../card/cardController"
import { createSimClient, type SimRoute } from "../../../card/simClient"
import copy from "./CardScreen.copy"
import styles from "./CardScreen.module.css"

/**
 * Creates provider events on the fake provider: a purchase, a settlement, a refund, a decision on
 * the application. It never changes the chain, a Vault or a balance. Shown only with a sim URL.
 */
export function SimPanel({
  baseUrl,
  state,
  controller,
}: {
  baseUrl: string
  state: CardViewState
  controller: CardController
}) {
  const sim = useMemo(() => createSimClient(baseUrl), [baseUrl])
  const snapshot = state.snapshot
  const card = snapshot?.cards[0]
  const fire = (route: SimRoute, body: Record<string, string | number>) =>
    void sim.send(route, body).then(() => controller.refresh())
  const cardBody = { cardId: card?.id ?? "", amountCents: 500 }
  return (
    <div className={styles.panel} data-testid="card-sim">
      <h3 className={styles.heading}>{copy.sim.title}</h3>
      <p className={styles.body}>{copy.sim.note}</p>
      <PrimaryGradientButton
        title={copy.sim.approve}
        buttonStyle="secondary"
        onClick={() => fire("decide-application", { decision: "approved" })}
      />
      <PrimaryGradientButton
        title={copy.sim.purchase}
        buttonStyle="secondary"
        isDisabled={!card}
        onClick={() => fire("purchase", { ...cardBody, merchant: "Test merchant" })}
      />
      <PrimaryGradientButton
        title={copy.sim.settle}
        buttonStyle="secondary"
        isDisabled={!card}
        onClick={() => fire("settle", cardBody)}
      />
      <PrimaryGradientButton
        title={copy.sim.refund}
        buttonStyle="secondary"
        isDisabled={!card}
        onClick={() => fire("refund", cardBody)}
      />
    </div>
  )
}
