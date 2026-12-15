import { useState } from "react"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import copy from "@obsidion/wallet-features/card/card.copy"
import { detailsErrors } from "@obsidion/wallet-features/card/kyc"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { cardConfig } from "../../../config/features"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import styles from "../CardScreen/CardScreen.module.css"

/** The identity step, then the contact details, the terms and the submit. */
export function CardApply({ flow }: { flow: CardFlow }) {
  const ui = useStore(flow.state)
  const [email, setEmail] = useState("")
  const [phone, setPhone] = useState("")
  const [accepted, setAccepted] = useState(false)
  const [tried, setTried] = useState(false)
  if (!ui.verified) {
    return (
      <div className={styles.stack}>
        <h2 className={styles.title}>{copy.verify.title}</h2>
        <p className={styles.muted}>{fmt(copy.verify.step, { n: 2 })}</p>
        <ol className={styles.steps}>
          <li>
            {copy.verify.steps.identity.title}: {copy.verify.steps.identity.body}
          </li>
          <li>{copy.verify.steps.details.title}</li>
          <li>
            {copy.verify.steps.approval.title}: {copy.verify.steps.approval.body}
          </li>
        </ol>
        <p className={styles.muted}>{copy.verify.privacy}</p>
        <PrimaryGradientButton
          title={copy.verify.open}
          leadingIcon="shield-check"
          onClick={flow.verifyIdentity}
          testId="card-zkpassport"
        />
      </div>
    )
  }
  const errors = tried ? detailsErrors({ email, phone, accepted }) : []
  const busy = ui.busy === "apply"
  return (
    <form
      className={styles.stack}
      onSubmit={(e) => {
        e.preventDefault()
        setTried(true)
        if (detailsErrors({ email, phone, accepted }).length === 0)
          void flow.apply({ email, phone })
      }}
    >
      <h2 className={styles.title}>{copy.details.title}</h2>
      <p className={styles.muted}>{fmt(copy.verify.step, { n: 3 })}</p>
      <p>
        <strong>{copy.verify.verified}</strong> {copy.verify.verifiedBody}
      </p>
      <TextField
        label={copy.details.email}
        type="email"
        inputMode="email"
        autoComplete="email"
        value={email}
        onChange={setEmail}
        error={errors.includes("email") ? copy.details.emailInvalid : undefined}
      />
      <TextField
        label={copy.details.phone}
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        value={phone}
        onChange={setPhone}
        error={errors.includes("phone") ? copy.details.phoneInvalid : undefined}
      />
      <p className={styles.muted}>{copy.details.phoneHint}</p>
      <p className={styles.muted}>{copy.details.codesNote}</p>
      <label className={styles.checkbox}>
        <input
          type="checkbox"
          checked={accepted}
          onChange={(e) => setAccepted(e.target.checked)}
          data-testid="card-terms"
        />
        <span>
          {copy.details.termsPrefix} {copy.details.terms}{" "}
          <span className={styles.muted}>
            ({fmt(copy.details.termsVersion, { version: cardConfig.termsVersion })})
          </span>
        </span>
      </label>
      {errors.includes("terms") && <p className={styles.error}>{copy.details.termsRequired}</p>}
      {ui.error !== undefined && (
        <p className={styles.error} role="alert">
          {errorMessage(ui.error)}
        </p>
      )}
      <PrimaryGradientButton
        title={copy.details.submit}
        isLoading={busy}
        onClick={() => {
          setTried(true)
          if (detailsErrors({ email, phone, accepted }).length === 0)
            void flow.apply({ email, phone })
        }}
        testId="card-submit"
      />
    </form>
  )
}
