import { useState } from "react"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { contact, setup } from "@obsidion/wallet-features/card/card.copy"
import type { CardPart } from "@obsidion/wallet-features/flows/card/cardPart"
import { useCardAction } from "../useCardAction"
import styles from "./CardScreen.module.css"

/** Changes the phone and email the card provider holds. The Card System stores neither. */
export function ContactForm({ card }: { card: CardPart }) {
  const [phone, setPhone] = useState("")
  const [email, setEmail] = useState("")
  const [done, setDone] = useState(false)
  const action = useCardAction()
  return (
    <div className={styles.form} data-testid="card-contact">
      <span className={styles.rowTitle}>{contact.title}</span>
      <span className={styles.muted}>{contact.hint}</span>
      <TextField label={setup.phone} value={phone} onChange={setPhone} inputMode="tel" />
      <TextField label={setup.email} value={email} onChange={setEmail} inputMode="email" />
      {action.error && <span className={styles.error}>{action.error}</span>}
      {done && <span className={styles.muted}>{contact.done}</span>}
      <PrimaryGradientButton
        buttonStyle="secondary"
        title={contact.button}
        isDisabled={!phone || !email}
        isLoading={action.busy}
        testId="card-contact-save"
        onClick={() =>
          void action.run(async () => {
            await card.commands.updateContact({ phone, email })
            setDone(true)
          })
        }
      />
    </div>
  )
}
