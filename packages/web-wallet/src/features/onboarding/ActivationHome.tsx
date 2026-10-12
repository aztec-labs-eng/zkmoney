import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { depositOwed } from "@obsidion/front-core"
import { Card, GradientHeroCard, Icon, NumberedStepRow } from "@obsidion/web-ds"
import { activationSteps, type ActivationStep } from "./activationSteps"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { getConfig } from "../../config/env"
import { ChooseNameSheet } from "./ChooseNameSheet"
import { useRegistrationAsk } from "./RegistrationAskLine"
import { formatDepositDue, formatDepositSeen } from "./steps/DepositTermsRows"
import {
  confirmRegistrationTag,
  useOpenRegistration,
  useRegistrationTagConfirmed,
} from "./openRegistration"
import { SecureNameNoticeCard } from "./SecureNameNoticeCard"

function StepsProgress({ steps }: { steps: ActivationStep[] }) {
  const done = steps.filter((step) => step.done).length
  return (
    <span
      className="ww-activation__progress"
      role="progressbar"
      aria-label="Activation steps done"
      aria-valuemin={0}
      aria-valuemax={steps.length}
      aria-valuenow={done}
    >
      {steps.map((step) => (
        <span key={step.id} className="ww-activation__segment" data-done={step.done || undefined} />
      ))}
      <span className="ww-activation__count">
        {done}/{steps.length}
      </span>
    </span>
  )
}

function stepClass(step: ActivationStep, next: ActivationStep | undefined): string {
  if (step.done) return "ww-activation__step ww-activation__step--done"
  if (step.busy) return "ww-activation__step ww-activation__step--busy"
  return step === next ? "ww-activation__step ww-activation__step--next" : "ww-activation__step"
}

/** Home's lead while the tag is pending: what is done, the deposit it needs, and what remains. */
export function ActivationHome() {
  const navigate = useNavigate()
  const open = useOpenRegistration()
  const confirmed = useRegistrationTagConfirmed(open?.record ?? null)
  const ask = useRegistrationAsk()
  const [choosing, setChoosing] = useState(false)
  if (!open || open.stage === "failed") return null
  const { record } = open
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const steps = activationSteps({
    tag: record.tag,
    confirmed,
    deposited: !depositOwed(open.stage),
  })
  const remaining = steps.filter((step) => !step.done)

  return (
    <section className="ww-activation" data-testid="activation-home">
      <header className="ww-activation__head">
        <h2 className="ww-activation__welcome">
          Welcome, <span className="ww-activation__tag">{open.record.tag}</span>
        </h2>
        <div className="ww-activation__status">
          <Icon name="check-circle" size={16} color="var(--accent-green)" />
          <span>You&apos;re almost there</span>
          <StepsProgress steps={steps} />
        </div>
      </header>
      <div className="ww-activation__grid">
        <SecureNameNoticeCard
          ask={(note) =>
            confirmed ? (
              <div className="ww-activation__deposit">
                <GradientHeroCard
                  avatar={<span className="ww-activation__eyebrow">Activate your account</span>}
                  title="Deposit funds"
                  subtitle={
                    <>
                      {ask?.total !== undefined && ask.remaining !== undefined ? (
                        <>
                          {formatDepositSeen(ask.seen, decimals)} of{" "}
                          {formatDepositDue(ask.total, decimals)} received. Deposit at least{" "}
                          {formatDepositDue(ask.remaining, decimals)} more to activate your account.
                        </>
                      ) : (
                        "Make your first deposit to start making payments."
                      )}
                      {note && <span className="ww-activation__note">{note}</span>}
                    </>
                  }
                  footer={
                    <button
                      type="button"
                      className="zkm-btn-reset ww-activation__cta"
                      data-testid="activation-deposit"
                      onClick={() => navigate("/deposit")}
                    >
                      Deposit now
                      <Icon name="arrow-right" size={14} />
                    </button>
                  }
                />
              </div>
            ) : (
              <div className="ww-activation__deposit" data-testid="activation-confirm-tag">
                <GradientHeroCard
                  avatar={<span className="ww-activation__eyebrow">Your tag</span>}
                  title={`Keep @${record.tag}?`}
                  subtitle={<>Keep this tag or choose your own.</>}
                  footer={
                    <span className="ww-activation__choices">
                      <button
                        type="button"
                        className="zkm-btn-reset ww-activation__choice"
                        onClick={() => confirmRegistrationTag(record)}
                      >
                        Keep @{record.tag}
                      </button>
                      <button
                        type="button"
                        className="zkm-btn-reset ww-activation__choice ww-activation__choice--ghost"
                        onClick={() => setChoosing(true)}
                      >
                        Choose your own
                      </button>
                    </span>
                  }
                />
              </div>
            )
          }
        />
        <Card className="ww-activation__steps" padding={20} radius={20}>
          <div className="ww-activation__steps-head">
            <span className="ww-activation__steps-title">Remaining steps</span>
            <span className="ww-activation__left">{remaining.length} left</span>
          </div>
          {steps.map((step) => (
            <NumberedStepRow
              key={step.id}
              icon={step.done ? "check" : undefined}
              className={stepClass(step, remaining[0])}
            >
              {step.label}
            </NumberedStepRow>
          ))}
        </Card>
      </div>
      {choosing && <ChooseNameSheet tag={record.tag} onClose={() => setChoosing(false)} />}
    </section>
  )
}
