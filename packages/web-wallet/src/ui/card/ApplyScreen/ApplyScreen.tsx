import { useState } from "react"
import { useStore } from "@obsidion/front-core/react"
import { Checkbox, InfoBox, PageHeader, PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import card from "@obsidion/wallet-features/card/card.copy"
import { errorWords } from "@obsidion/wallet-features/card/cardSelectors"
import { useCard } from "../CardContext"
import copy from "./ApplyScreen.copy"
import styles from "./ApplyScreen.module.css"

const PHONE_RE = /^\+\d{8,15}$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** The contact fields, the disclosures and the KYC step of an application. */
export function ApplyScreen({ country, onBack }: { country: string; onBack: () => void }) {
  const { controller } = useCard()
  const action = useStore(controller.action)
  const [phone, setPhone] = useState("")
  const [email, setEmail] = useState("")
  const [accepted, setAccepted] = useState(false)
  const [touched, setTouched] = useState(false)
  const test = controller.env === "test"
  const phoneOk = PHONE_RE.test(phone.replace(/[\s-]/g, ""))
  const emailOk = EMAIL_RE.test(email)
  const busy = action.status === "working" && action.name === "apply"
  const failed = action.status === "failed" && action.name === "apply"
  const ready = phoneOk && emailOk && accepted && test

  return (
    <div className={styles.stack}>
      <PageHeader title={card.apply.title} back={{ label: card.common.back, onClick: onBack }} />
      <p>{card.apply.lead}</p>
      <InfoBox title={card.apply.kycTitle} tone="note">
        {card.apply.kycLead} {test ? card.apply.kycTest : card.apply.kycNone}
      </InfoBox>
      <TextField
        label={card.apply.phone}
        value={phone}
        onChange={setPhone}
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        placeholder={copy.phonePlaceholder}
        error={touched && !phoneOk ? copy.phoneError : undefined}
        valid={phoneOk}
      />
      <TextField
        label={card.apply.email}
        value={email}
        onChange={setEmail}
        type="email"
        inputMode="email"
        autoComplete="email"
        autoCapitalize="none"
        placeholder={copy.emailPlaceholder}
        error={touched && !emailOk ? copy.emailError : undefined}
        valid={emailOk}
      />
      <div className={styles.consent}>
        <Checkbox checked={accepted} onChange={setAccepted} label={card.apply.disclosures} />
        <span>{card.apply.disclosures}</span>
      </div>
      {failed && <InfoBox tone="alert">{errorWords(action.error)}</InfoBox>}
      <PrimaryGradientButton
        title={busy ? copy.working : card.apply.submit}
        isLoading={busy}
        isDisabled={busy || !test}
        isDimmed={!ready}
        onClick={() => {
          setTouched(true)
          if (ready) void controller.apply({ phone: phone.replace(/[\s-]/g, ""), email, country })
        }}
      />
    </div>
  )
}
