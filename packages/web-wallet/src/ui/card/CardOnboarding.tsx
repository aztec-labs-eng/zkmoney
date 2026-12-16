import { useState } from "react"
import { bestEffort } from "@obsidion/core/errors"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import type { Application } from "@obsidion/front-core"
import copy from "@obsidion/wallet-features/card/card.copy"
import { cardVault, centsToUnits, usdToCents } from "@obsidion/wallet-features/card/cardView"
import type { CardOverview } from "@obsidion/wallet-features/flows/card/cardOverview"
import type { CardController, CardState } from "@obsidion/wallet-features/flows/card/CardController"
import type { CardDeps } from "@obsidion/wallet-features/flows/card/cardPorts"
import styles from "./card.module.css"
import { failureWords, money } from "./cardText"
import { AmountField, useWalletBalanceCents } from "./cardSheets"

interface Props {
  controller: CardController
  deps: CardDeps
  overview: CardOverview
  state: CardState
}

const EMPTY: Application = {
  email: "",
  phone: "",
  firstName: "",
  lastName: "",
  birthDate: "",
  countryOfResidence: "",
}

const PHONE = /^\+\d{6,15}$/

function Failure({ state }: { state: CardState }) {
  return state.kind === "ready" && state.failed !== undefined ? (
    <div className={styles.error} role="alert" data-testid="card-error">
      {failureWords(state.failed)}
    </div>
  ) : null
}

/** Step 1 to 3: the application, with the phone and email the provider uses (B-UFR-1). */
export function ApplyScreen({ controller, state, correct = false }: Props & { correct?: boolean }) {
  const [form, setForm] = useState<Application>(EMPTY)
  const set = (key: keyof Application) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }))
  const busy = state.kind === "ready" ? state.busy : undefined
  const phoneOk = PHONE.test(form.phone.replace(/[\s-]/g, ""))
  const valid =
    phoneOk &&
    /^\S+@\S+\.\S+$/.test(form.email) &&
    form.firstName !== "" &&
    form.lastName !== "" &&
    /^\d{4}-\d{2}-\d{2}$/.test(form.birthDate) &&
    /^[A-Za-z]{2}$/.test(form.countryOfResidence)
  const submit = () => {
    const application = {
      ...form,
      phone: form.phone.replace(/[\s-]/g, ""),
      countryOfResidence: form.countryOfResidence.toUpperCase(),
    }
    void bestEffort(
      "unknown",
      correct ? controller.correctApplication(application) : controller.apply(application),
    )
  }
  return (
    <div className={styles.page} data-testid="card-apply">
      <h1 className={styles.title}>{copy.apply.title}</h1>
      <div className={styles.sub}>{copy.apply.intro}</div>
      <div className={styles.sheetNote}>{copy.apply.detailsNote}</div>
      <TextField
        label={copy.apply.firstName}
        value={form.firstName}
        onChange={set("firstName")}
        autoComplete="given-name"
      />
      <TextField
        label={copy.apply.lastName}
        value={form.lastName}
        onChange={set("lastName")}
        autoComplete="family-name"
      />
      <TextField
        label={copy.apply.birthDate}
        placeholder="1990-01-31"
        value={form.birthDate}
        onChange={set("birthDate")}
      />
      <TextField
        label={copy.apply.country}
        placeholder={copy.countryPlaceholder}
        value={form.countryOfResidence}
        onChange={set("countryOfResidence")}
      />
      <TextField
        label={copy.apply.email}
        value={form.email}
        onChange={set("email")}
        type="email"
        inputMode="email"
        autoComplete="email"
      />
      <TextField
        label={copy.apply.phone}
        value={form.phone}
        onChange={set("phone")}
        inputMode="tel"
        autoComplete="tel"
        error={form.phone !== "" && !phoneOk ? copy.apply.phoneHint : undefined}
      />
      <Failure state={state} />
      <PrimaryGradientButton
        title={copy.apply.submit}
        isLoading={busy === "applying"}
        isDisabled={!valid}
        onClick={submit}
        testId="card-apply-submit"
      />
    </div>
  )
}

export function ReviewingScreen({ controller }: Props) {
  return (
    <div className={styles.centered} data-testid="card-reviewing">
      <h1 className={styles.title}>{copy.reviewing.title}</h1>
      <div className={styles.sub}>{copy.reviewing.body}</div>
      <PrimaryGradientButton
        title={copy.retry}
        buttonStyle="secondary"
        onClick={() => void controller.refresh()}
      />
    </div>
  )
}

export function DeclinedScreen(props: Props) {
  const [correcting, setCorrecting] = useState(false)
  if (correcting) return <ApplyScreen {...props} correct />
  return (
    <div className={styles.centered} data-testid="card-declined">
      <h1 className={styles.title}>{copy.declined.title}</h1>
      <div className={styles.sub}>{copy.declined.body}</div>
      <PrimaryGradientButton
        title={copy.declined.correct}
        buttonStyle="secondary"
        onClick={() => setCorrecting(true)}
      />
    </div>
  )
}

/** Step 6: fund the vault from the balance and create the card. A funded vault with no card resumes at the card. */
export function SetupScreen({ controller, deps, overview, state }: Props) {
  const vault = cardVault(overview)
  const balance = useWalletBalanceCents()
  const [amount, setAmount] = useState("")
  const [failed, setFailed] = useState<unknown>()
  const busy = state.kind === "ready" ? state.busy : undefined
  const cents = usdToCents(amount)
  const tooMuch = cents !== undefined && balance !== undefined && cents > balance
  const run = (job: () => Promise<unknown>) => {
    setFailed(undefined)
    job().catch((e: unknown) => setFailed(e))
  }
  const resume = vault !== undefined
  return (
    <div className={styles.page} data-testid="card-setup">
      <h1 className={styles.title}>{copy.setup.title}</h1>
      <div className={styles.steps}>
        <span className={vault ? styles.stepDone : styles.stepTodo}>
          {vault ? "✓" : "○"} {copy.setup.fundStep}
        </span>
        <span className={styles.stepTodo}>○ {copy.setup.cardStep}</span>
      </div>
      {resume ? (
        <div className={styles.sheetNote}>{copy.setup.resume}</div>
      ) : (
        <>
          <AmountField
            label={copy.setup.amount}
            value={amount}
            onChange={setAmount}
            maxCents={balance}
            error={tooMuch ? copy.errors.generic : undefined}
          />
          <div className={styles.sheetNote}>{copy.setup.note}</div>
        </>
      )}
      {busy && (
        <div className={styles.notice} role="status">
          {copy.working[busy]}
        </div>
      )}
      {failed !== undefined && (
        <div className={styles.error} role="alert" data-testid="card-setup-error">
          <strong>{copy.setup.failedTitle}</strong> {copy.setup.failedBody} {failureWords(failed)}
        </div>
      )}
      <Failure state={state} />
      <PrimaryGradientButton
        title={
          resume
            ? copy.setup.resumeSubmit
            : cents
            ? `${copy.setup.submit} ${money(cents)}`
            : copy.setup.submit
        }
        isLoading={busy === "creating" || busy === "issuing"}
        isDisabled={resume ? false : !cents || cents <= 0n || tooMuch}
        onClick={() =>
          run(async () => {
            const address =
              vault?.address ??
              (await controller.createVault(centsToUnits(cents!, deps.unitsPerCent)))
            await controller.issue(address)
          })
        }
        testId="card-setup-submit"
      />
    </div>
  )
}
