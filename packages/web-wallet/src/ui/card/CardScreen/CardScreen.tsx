import { useState, type ReactNode } from "react"
import { GradientText, PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import type { IdentityVerifier } from "@obsidion/front-core"
import { openCardKit, type CardSession } from "@obsidion/wallet-features/flows/card/cardKit"
import {
  openCardScreenFlow,
  type CardState,
} from "@obsidion/wallet-features/flows/card/cardScreenFlow"
import {
  selectCard,
  selectDeclines,
  selectFunds,
  selectHistory,
  selectStage,
} from "@obsidion/wallet-features/card/cardView"
import copy from "@obsidion/wallet-features/card/CardScreen.copy"
import { cardBuildEnv } from "../../../config/card"
import { useSession } from "../../../session/session"
import { useScreenFlow } from "../../parts/useScreenFlow"

/** The test verifier: it passes at once with a new proof hash. zkPassport replaces it. */
const TEST_VERIFIER: IdentityVerifier = {
  verify: async () => ({ pass: true, age: 30, nationality: "GB", documentCountry: "GB" }),
}

const dollars = (cents: bigint) => {
  const whole = cents / 100n
  const part = (cents % 100n).toString().padStart(2, "0")
  return `$${whole.toString()}.${part}`
}

/** Whole cents from what a person typed in dollars, or undefined when it is not a positive amount. */
function centsOf(text: string): bigint | undefined {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim())
  if (!match) return undefined
  const cents = BigInt(match[1]!) * 100n + BigInt((match[2] ?? "").padEnd(2, "0") || "0")
  return cents > 0n ? cents : undefined
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="ww-card-section" data-testid={`card-section-${id}`}>
      <h2 className="ww-card-section__title">{title}</h2>
      {children}
    </section>
  )
}

function AmountForm({
  label,
  action,
  disabled,
  onSubmit,
  testId,
}: {
  label: string
  action: string
  disabled: boolean
  onSubmit: (cents: bigint) => void
  testId: string
}) {
  const [text, setText] = useState("")
  const cents = centsOf(text)
  return (
    <div>
      <TextField label={label} value={text} onChange={setText} inputMode="decimal" />
      <PrimaryGradientButton
        title={action}
        isDisabled={disabled || cents === undefined}
        onClick={() => cents !== undefined && onSubmit(cents)}
        testId={`${testId}-submit`}
      />
    </div>
  )
}

/** The fields of the provider's application, by key. `address` fields go in a nested object. */
const FIELDS = [
  "firstName",
  "lastName",
  "birthDate",
  "nationalId",
  "countryOfIssue",
  "email",
  "phoneCountryCode",
  "phoneNumber",
  "occupation",
  "annualSalary",
  "accountPurpose",
  "expectedMonthlyVolume",
] as const
const ADDRESS_FIELDS = ["line1", "city", "region", "postalCode", "country"] as const

function ApplicationForm({
  disabled,
  onSubmit,
}: {
  disabled: boolean
  onSubmit: (application: Record<string, unknown>) => void
}) {
  const [values, setValues] = useState<Record<string, string>>({})
  const set = (key: string) => (value: string) => setValues((v) => ({ ...v, [key]: value }))
  const filled = [...FIELDS, "line1", "city", "postalCode", "country"].every((k) =>
    values[k]?.trim(),
  )
  return (
    <div>
      {FIELDS.map((key) => (
        <TextField
          key={key}
          label={copy.application[key]}
          value={values[key] ?? ""}
          onChange={set(key)}
        />
      ))}
      {ADDRESS_FIELDS.map((key) => (
        <TextField
          key={key}
          label={copy.application[key]}
          value={values[key] ?? ""}
          onChange={set(key)}
        />
      ))}
      <PrimaryGradientButton
        title={copy.apply.action}
        isDisabled={disabled || !filled}
        onClick={() => {
          const application: Record<string, unknown> = {}
          for (const key of FIELDS) application[key] = values[key]?.trim()
          application.address = {
            line1: values.line1?.trim(),
            city: values.city?.trim(),
            ...(values.region?.trim() ? { region: values.region.trim() } : {}),
            postalCode: values.postalCode?.trim(),
            countryCode: values.country?.trim().toUpperCase(),
          }
          onSubmit(application)
        }}
        testId="card-apply"
      />
    </div>
  )
}

function failureLine(state: CardState): string | undefined {
  const failure = state.failure
  if (!failure) return undefined
  const known = copy.errors as Record<string, string>
  if (failure.code === "partial_withdrawal")
    return `${copy.withdraw.partial} ${dollars(BigInt(failure.doneCents ?? "0"))}`
  return known[failure.code] ?? copy.errors.unknown
}

function exitDate(seconds: number): string {
  return new Date(seconds * 1000).toLocaleDateString()
}

/** The Card tab. It loads on its own route, so its code and the Vault artifact load only when it opens. */
export default function CardScreen() {
  const session = useSession()
  const flow = useScreenFlow(session, (latest) =>
    openCardScreenFlow({
      open: (signal) =>
        openCardKit(latest() as unknown as CardSession, cardBuildEnv(TEST_VERIFIER), signal),
    }),
  )
  const state = useStore(flow.state)
  const { overview, busy } = state
  const stage = selectStage(overview)
  const card = selectCard(overview)
  const funds = selectFunds(overview)
  const history = selectHistory(overview)
  const declines = selectDeclines(overview)
  const working = busy !== undefined
  const error = failureLine(state)

  return (
    <div className="ww-panel ww-panel--card" data-testid="card-screen" data-stage={stage}>
      <div className="ww-panel__head">
        <GradientText size={24} weight={700}>
          {copy.title}
        </GradientText>
      </div>
      <div className="ww-panel__scroll">
        {error && (
          <p role="alert" data-testid="card-error" data-code={state.failure?.code}>
            {error}
          </p>
        )}
        {overview === undefined && busy === "load" && <p>{copy.loading}</p>}
        {overview === undefined && busy === undefined && (
          <PrimaryGradientButton title={copy.retry} onClick={() => void flow.refresh()} />
        )}

        {stage === "apply" && (
          <Section id="apply" title={copy.apply.title}>
            <p>{copy.apply.body}</p>
            <ApplicationForm disabled={working} onSubmit={(a) => void flow.setUp(a)} />
          </Section>
        )}
        {stage === "applying" && <p>{copy.apply.pending}</p>}
        {stage === "refused" && <p>{copy.apply.refused}</p>}
        {stage === "setup" && (
          <Section id="setup" title={copy.setup.title}>
            <p>{copy.setup.body}</p>
            <PrimaryGradientButton
              title={copy.setup.action}
              isDisabled={working}
              onClick={() => void flow.setUp({})}
              testId="card-setup"
            />
          </Section>
        )}

        {(stage === "active" || stage === "locked") && card && (
          <>
            <Section id="card" title={copy.title}>
              <p data-testid="card-status">
                {stage === "locked" ? copy.status.locked : copy.status.active}
                {card.last4 ? ` ····${card.last4}` : ""}
              </p>
              <PrimaryGradientButton
                title={stage === "locked" ? copy.unlock : copy.lock}
                isDisabled={working}
                onClick={() => void flow.lock(stage !== "locked")}
                testId="card-lock"
              />
              {state.details ? (
                <div data-testid="card-details">
                  <p>
                    {copy.details.number}: {state.details.pan}
                  </p>
                  <p>
                    {copy.details.cvc}: {state.details.cvc}
                  </p>
                  <p>{copy.details.note}</p>
                  <PrimaryGradientButton
                    title={copy.details.hide}
                    onClick={() => flow.hideDetails()}
                  />
                </div>
              ) : (
                <PrimaryGradientButton
                  title={copy.details.show}
                  isDisabled={working}
                  onClick={() => void flow.showDetails()}
                  testId="card-show-details"
                />
              )}
            </Section>

            <Section id="funds" title={copy.funds.available}>
              <p data-testid="card-available">{dollars(funds.availableCents)}</p>
              {funds.creditCents > 0n && (
                <p>
                  {copy.funds.credit}: {dollars(funds.creditCents)}
                </p>
              )}
              <h3>{copy.funds.whyHeld}</h3>
              {funds.held.length === 0 ? (
                <p>{copy.funds.none}</p>
              ) : (
                <ul data-testid="card-held">
                  {funds.held.map((hold) => (
                    <li key={hold.txnId}>
                      {dollars(hold.cents)} {copy.funds.holdLine}
                      {hold.merchant ? ` (${hold.merchant})` : ""}
                    </li>
                  ))}
                </ul>
              )}
              {funds.unpaidCents > 0n && (
                <p>
                  {copy.funds.unpaid}: {dollars(funds.unpaidCents)}
                </p>
              )}
            </Section>

            <Section id="fund" title={copy.fund.title}>
              <AmountForm
                label={copy.fund.amount}
                action={copy.fund.action}
                disabled={working}
                onSubmit={(cents) => void flow.fund(cents)}
                testId="card-fund"
              />
            </Section>

            <Section id="withdraw" title={copy.withdraw.title}>
              <AmountForm
                label={copy.withdraw.amount}
                action={copy.withdraw.action}
                disabled={working}
                onSubmit={(cents) => void flow.withdraw(cents)}
                testId="card-withdraw"
              />
            </Section>

            <Section id="exit" title={copy.exit.title}>
              <p>{copy.exit.body}</p>
              {state.exit ? (
                <>
                  <p data-testid="card-exit-date">
                    {copy.exit.payableOn} {exitDate(state.exit.payableAt)}
                  </p>
                  <PrimaryGradientButton
                    title={copy.exit.ready}
                    isDisabled={working || state.exit.payableAt * 1000 > session.page.now()}
                    onClick={() => void flow.completeExit(BigInt(state.exit!.cents))}
                    testId="card-exit-complete"
                  />
                </>
              ) : (
                <AmountForm
                  label={copy.withdraw.amount}
                  action={copy.exit.request}
                  disabled={working}
                  onSubmit={(cents) => void flow.requestExit(cents)}
                  testId="card-exit"
                />
              )}
            </Section>

            <Section id="history" title={copy.history.title}>
              {history.length === 0 && declines.length === 0 ? (
                <p>{copy.history.none}</p>
              ) : (
                <ul data-testid="card-history">
                  {history.map((tx) => (
                    <li key={tx.id} data-status={tx.status}>
                      {tx.merchant} {dollars(tx.cents)} {tx.status}
                    </li>
                  ))}
                </ul>
              )}
              {declines.length > 0 && (
                <>
                  <h3>{copy.history.declines}</h3>
                  <ul data-testid="card-declines">
                    {declines.map((d, i) => (
                      <li key={`${d.at}-${i}`}>
                        {dollars(BigInt(d.amount))} {d.explanation}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Section>
          </>
        )}

        {stage !== "apply" && stage !== "applying" && stage !== "refused" && (
          <Section id="recovery" title={copy.recovery.title}>
            <p>{copy.recovery.body}</p>
            <PrimaryGradientButton
              buttonStyle="danger"
              title={copy.recovery.action}
              isDisabled={working}
              onClick={() => void flow.recover()}
              testId="card-recover"
            />
            {state.recoveryAppliesAt !== undefined && (
              <>
                <p data-testid="card-recovery-date">
                  {copy.recovery.appliesAt} {exitDate(state.recoveryAppliesAt)}
                </p>
                <PrimaryGradientButton
                  title={copy.recovery.registerAgain}
                  isDisabled={working}
                  onClick={() => void flow.registerAgain()}
                  testId="card-register-again"
                />
              </>
            )}
          </Section>
        )}
      </div>
    </div>
  )
}
