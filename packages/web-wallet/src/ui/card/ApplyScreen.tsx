import { PrimaryGradientButton } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/card.copy"
import { finishCard, runApply, type ApplyStage } from "@obsidion/wallet-features/card/cardPort"
import type { Applicant } from "@obsidion/front-core"
import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { useCard } from "./CardProvider"
import { CARD_PATH, CardScreen, ErrorNote, Field, Note, useAction } from "./cardParts"
import styles from "./card.module.css"

const STAGE_WORDS: Record<ApplyStage, string> = {
  vault: copy.apply.steps.vault,
  session: copy.apply.steps.session,
  apply: copy.apply.steps.apply,
  done: copy.apply.pending,
}

/**
 * The apply flow (UFR 1): the terms, the identity step, then the Vault, the session and the application. When the
 * provider approves, it issues the card and puts it on the Vault. The identity step is the `KycStep` interface: this
 * build shows its stub.
 */
export function ApplyScreen() {
  const { port, overview, reload } = useCard()
  const navigate = useNavigate()
  const [accepted, setAccepted] = useState(false)
  const [stage, setStage] = useState<ApplyStage | undefined>()
  const [applicant, setApplicant] = useState<Applicant>({
    firstName: "",
    lastName: "",
    email: "",
    birthDate: "",
    country: "",
  })
  const complete = Object.values(applicant).every((v) => v.trim() !== "")
  const loaded = overview.status === "ready" ? overview.value : undefined
  const vault = loaded?.vault
  const application = loaded?.application

  const start = useAction(async () => {
    await runApply(port, {
      vault,
      applicant,
      onStage: setStage,
    })
  }, reload)
  const issue = useAction(async () => {
    if (vault) await finishCard(port, vault)
  }, reload)

  if (loaded?.cards.some((c) => c.status !== "cancelled")) {
    return (
      <CardScreen title={copy.apply.title}>
        <Note testId="card-apply-done">{copy.apply.done}</Note>
        <PrimaryGradientButton
          title={copy.apply.open}
          onClick={() => navigate(CARD_PATH)}
          testId="card-apply-open"
        />
      </CardScreen>
    )
  }

  if (application?.status === "approved") {
    return (
      <CardScreen title={copy.apply.title}>
        <Note testId="card-apply-approved">{copy.apply.approved}</Note>
        <ErrorNote message={issue.error} />
        <PrimaryGradientButton
          title={copy.home.issue}
          isLoading={issue.busy}
          onClick={() => void issue.run()}
          testId="card-apply-issue"
        />
      </CardScreen>
    )
  }

  if (application && application.status !== "declined") {
    return (
      <CardScreen title={copy.apply.title}>
        <Note testId="card-apply-pending">{copy.apply.pending}</Note>
      </CardScreen>
    )
  }

  return (
    <CardScreen title={copy.apply.title}>
      <p>{copy.apply.intro}</p>
      {application?.status === "declined" && (
        <Note testId="card-apply-declined">{copy.apply.declined}</Note>
      )}
      <h3>{copy.apply.termsTitle}</h3>
      <ul className={styles.list} data-testid="card-terms">
        {copy.apply.terms.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <label className={styles.checkbox}>
        <input
          type="checkbox"
          data-testid="card-accept"
          checked={accepted}
          onChange={(e) => setAccepted(e.target.checked)}
        />
        {copy.apply.accept}
      </label>
      {(Object.keys(applicant) as (keyof Applicant)[]).map((field) => (
        <Field
          key={field}
          label={copy.apply.fields[field]}
          value={applicant[field]}
          onChange={(value) => setApplicant({ ...applicant, [field]: value })}
          testId={`card-applicant-${field}`}
        />
      ))}
      <h3>{copy.apply.kycTitle}</h3>
      <p>{copy.apply.kycBody}</p>
      <div className={styles.qr} data-testid="card-kyc-stub">
        {copy.apply.kycStub}
      </div>
      {start.busy && stage && <p data-testid="card-apply-stage">{STAGE_WORDS[stage]}</p>}
      <ErrorNote message={start.error} />
      <PrimaryGradientButton
        title={copy.apply.start}
        isDisabled={!accepted || !complete}
        isLoading={start.busy}
        onClick={() => void start.run()}
        testId="card-apply-start"
      />
    </CardScreen>
  )
}
