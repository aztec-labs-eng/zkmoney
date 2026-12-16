import { useState } from "react"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { fmt } from "@obsidion/wallet-features/fmt"
import copy, { setup } from "@obsidion/wallet-features/card/card.copy"
import { usdUnits, type SetupStep } from "@obsidion/wallet-features/card/cardView"
import type { CardData } from "@obsidion/wallet-features/flows/card/useCard"
import type { CardPart } from "@obsidion/wallet-features/flows/card/cardPart"
import { parseCardAmount } from "../amount"
import { useCardAction } from "../useCardAction"
import styles from "./CardScreen.module.css"

type Props = { card: CardPart; data: CardData; step: SetupStep; config: CardConfigView | undefined }

/** What the setup reads of the Card API's `/config`. */
export interface CardConfigView {
  defaultPerTxn: bigint
  defaultPerDay: bigint
}

/** The steps before the card is ready, each an action the Card System or the chain waits for. */
export function SetupSteps({ card, data, step, config }: Props) {
  switch (step) {
    case "unavailable":
      return <Note title={setup.title} body={setup.unavailable} />
    case "locked":
      return <Note title={setup.title} body={setup.locked} />
    case "unbound":
      return <Unlock card={card} />
    case "apply":
      return <Apply card={card} correct={false} />
    case "pending":
      return data.application?.canCorrect ? (
        <>
          <Note title={setup.pendingTitle} body={setup.pendingBody} />
          <Apply card={card} correct />
        </>
      ) : (
        <Note title={setup.pendingTitle} body={setup.pendingBody} />
      )
    case "declined":
      return <Note title={setup.declinedTitle} body={setup.declinedBody} />
    case "createVault":
      return <CreateVault card={card} config={config} />
    case "issueCard":
      return <Issue card={card} vault={data.vault?.address} />
    case "addCard":
      return <AddCard card={card} row={data.card} />
    case "ready":
      return null
  }
}

function Note({ title, body }: { title: string; body: string }) {
  return (
    <div className={styles.group} data-testid="card-setup-note">
      <span className={styles.rowTitle}>{title}</span>
      <span className={styles.muted}>{body}</span>
    </div>
  )
}

function Unlock({ card }: { card: CardPart }) {
  const action = useCardAction()
  return (
    <div className={styles.group}>
      <span className={styles.rowTitle}>{copy.heading}</span>
      <span className={styles.muted}>{setup.unbound}</span>
      {action.error && <span className={styles.error}>{action.error}</span>}
      <PrimaryGradientButton
        title={setup.unlockButton}
        isLoading={action.busy}
        testId="card-unlock"
        onClick={() =>
          void action.run(async () => {
            await card.commands.unlock()
            await card.session.start()
          })
        }
      />
    </div>
  )
}

function Apply({ card, correct }: { card: CardPart; correct: boolean }) {
  const [phone, setPhone] = useState("")
  const [email, setEmail] = useState("")
  const [token, setToken] = useState("")
  const action = useCardAction()
  return (
    <div className={styles.form}>
      <span className={styles.rowTitle}>{setup.applyTitle}</span>
      <span className={styles.muted}>{setup.applyBody}</span>
      <TextField label={setup.phone} value={phone} onChange={setPhone} inputMode="tel" />
      <TextField label={setup.email} value={email} onChange={setEmail} inputMode="email" />
      <TextField label={setup.kycToken} value={token} onChange={setToken} />
      <span className={styles.muted}>{setup.kycUnavailable}</span>
      {action.error && <span className={styles.error}>{action.error}</span>}
      <PrimaryGradientButton
        title={correct ? setup.correct : setup.submit}
        isDisabled={!phone || !email}
        isLoading={action.busy}
        testId="card-apply"
        onClick={() =>
          void action.run(() =>
            card.commands.apply(
              { kycToken: token, phone, email, signedAt: card.host.page.now() },
              correct,
            ),
          )
        }
      />
    </div>
  )
}

function CreateVault({ card, config }: { card: CardPart; config: CardConfigView | undefined }) {
  const [text, setText] = useState("")
  const [perTxn, setPerTxn] = useState("")
  const [perDay, setPerDay] = useState("")
  const action = useCardAction()
  const amount = parseCardAmount(text)
  const txn = parseCardAmount(perTxn) ?? config?.defaultPerTxn
  const day = parseCardAmount(perDay) ?? config?.defaultPerDay
  return (
    <div className={styles.form}>
      <span className={styles.rowTitle}>{setup.fundTitle}</span>
      <span className={styles.muted}>{setup.fundBody}</span>
      <TextField label={setup.fundAmount} value={text} onChange={setText} inputMode="decimal" />
      <span className={styles.rowTitle}>{setup.capsTitle}</span>
      <TextField
        label={setup.perTxn}
        value={perTxn}
        onChange={setPerTxn}
        inputMode="decimal"
        placeholder={config ? usdUnits(config.defaultPerTxn) : undefined}
      />
      <TextField
        label={setup.perDay}
        value={perDay}
        onChange={setPerDay}
        inputMode="decimal"
        placeholder={config ? usdUnits(config.defaultPerDay) : undefined}
      />
      {action.error && <span className={styles.error}>{action.error}</span>}
      <PrimaryGradientButton
        title={
          amount === undefined
            ? setup.fundTitle
            : fmt(setup.fundButton, { amount: usdUnits(amount) })
        }
        isDisabled={amount === undefined || txn === undefined || day === undefined}
        isLoading={action.busy}
        testId="card-create-vault"
        onClick={() =>
          amount !== undefined &&
          txn !== undefined &&
          day !== undefined &&
          void action.run(() => card.commands.createVault({ amount, perTxn: txn, perDay: day }))
        }
      />
    </div>
  )
}

function Issue({ card, vault }: { card: CardPart; vault: string | undefined }) {
  const action = useCardAction()
  return (
    <div className={styles.group}>
      <span className={styles.rowTitle}>{setup.issueTitle}</span>
      <span className={styles.muted}>{setup.issueBody}</span>
      {action.error && <span className={styles.error}>{action.error}</span>}
      <PrimaryGradientButton
        title={setup.issueButton}
        isDisabled={vault === undefined}
        isLoading={action.busy}
        testId="card-issue"
        onClick={() => vault !== undefined && void action.run(() => card.commands.issueCard(vault))}
      />
    </div>
  )
}

function AddCard({ card, row }: { card: CardPart; row: CardData["card"] }) {
  const action = useCardAction()
  return (
    <div className={styles.group}>
      <span className={styles.rowTitle}>{setup.addCardTitle}</span>
      <span className={styles.muted}>{setup.addCardBody}</span>
      {action.error && <span className={styles.error}>{action.error}</span>}
      <PrimaryGradientButton
        title={setup.addCardButton}
        isDisabled={row === undefined}
        isLoading={action.busy}
        testId="card-add-card"
        onClick={() => row && void action.run(() => card.commands.addCard(row))}
      />
    </div>
  )
}
