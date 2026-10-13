import { useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { formatUnits } from "viem"
import { depositOwed, useAccountContext, useAztecContext } from "@obsidion/front-core"
import {
  GradientHeroCard,
  GradientText,
  Icon,
  PrimaryGradientButton,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { REGISTRATION_ASK_DEPOSIT_TOTAL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { getConfig } from "../../config/env"
import { fireOnboardingEvent } from "../../lib/analytics"
import tagCardCoins from "../../assets/onboarding/tag-card-coins.webp"
import tagCardGlow from "../../assets/onboarding/tag-card-glow.svg"
import { Modal } from "../../ui/Modal"
import { usdFigure } from "../../ui/format"
import { activationSteps, type ActivationStep } from "./activationSteps"
import { ChooseNameSheet, PAY_PRICE } from "./ChooseNameSheet"
import { chooseOwnName } from "./chooseOwnName"
import { usePastUserCheck, PastUserSteps } from "./PastUserRoute"
import { registrationRouteFor, rememberRegistrationRoute } from "./registrationFunnel"
import { useRegistrationAsk } from "./RegistrationAskLine"
import { formatDepositDue, formatDepositSeen } from "./steps/DepositTermsRows"
import { registrationOffer } from "./registrationAsk"
import { useRegistrationTerms } from "./registrationTerms"
import {
  confirmRegistrationTag,
  useOpenRegistration,
  useRegistrationTagConfirmed,
} from "./openRegistration"
import { SecureNameNoticeCard } from "./SecureNameNoticeCard"
import { clearTagWelcome, setPicking, tagWelcomeFor, usePicking } from "./tagPick"

// A drawn tag is free, so its deposit is the earned-tag total.
const RANDOM_TAG_DEPOSIT = usdFigure(formatUnits(REGISTRATION_ASK_DEPOSIT_TOTAL.earned_tag, 18))
const TITLES: Record<ActivationStep["id"], string> = {
  cypherpunk: "You’re a cypherpunk",
  tag: "Pick your tag",
  deposit: "Activate your account",
}
const TAG_PITCH = "Get paid at @tag.zk.money."
const depositPitch = (amount: string) =>
  `Deposit ${amount} or more. It stays yours and lands in about 7 minutes.`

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

function lede(steps: ActivationStep[]): string {
  const left = steps.filter((step) => !step.done && !step.busy).length
  if (left === 0) return "Almost there. Your account is activating."
  if (left === 1) return "One more step to use private payments."
  return `Complete these ${left} steps to use private payments.`
}

/**
 * The welcome card: done steps and the ones after it as rows, the current step as `current`.
 * `detail` is each row's second line.
 */
function ActivationSteps(props: {
  testId: string
  steps: ActivationStep[]
  detail: Record<ActivationStep["id"], string>
  current: ReactNode
  children?: ReactNode
}) {
  const at = props.steps.findIndex((step) => !step.done)
  return (
    <section className="ww-activation" data-testid={props.testId}>
      <header className="ww-activation__head">
        <h2 className="ww-activation__welcome">Welcome</h2>
        <div className="ww-activation__status">
          <span>{lede(props.steps)}</span>
          <StepsProgress steps={props.steps} />
        </div>
      </header>
      <div className="ww-activation__list">
        {props.steps.map((step, i) =>
          i === at ? (
            <div key={step.id}>{props.current}</div>
          ) : (
            <div key={step.id} className="ww-activation__step" data-step-done={step.done}>
              <Icon
                name="check-circle"
                size={24}
                color={step.done ? "var(--accent-green)" : "var(--text-secondary)"}
              />
              <span>
                <b>{TITLES[step.id]}</b>
                <span>{props.detail[step.id]}</span>
              </span>
            </div>
          ),
        )}
      </div>
      {props.children}
    </section>
  )
}

function StepHero(props: { step: number; title: string; body: ReactNode; cta: ReactNode }) {
  return (
    <div className="ww-activation__hero">
      <GradientHeroCard
        avatar={<span className="ww-activation__eyebrow">Step {props.step} of 3</span>}
        title={props.title}
        subtitle={props.body}
        footer={props.cta}
      />
    </div>
  )
}

function TagHero({ onPick }: { onPick: () => void }) {
  return (
    <StepHero
      step={2}
      title={TITLES.tag}
      body={TAG_PITCH}
      cta={
        <button
          type="button"
          className="zkm-btn-reset ww-activation__cta"
          data-testid="activation-pick-tag"
          onClick={onPick}
        >
          Pick your tag
          <Icon name="arrow-right" size={14} />
        </button>
      }
    />
  )
}

/** Random or own tag. The drawn tag stays hidden until the user keeps it. */
function PickTagModal(props: {
  onRandom: () => void
  onChooseOwn: () => void
  onClose: () => void
}) {
  const [own, setOwn] = useState(false)
  return (
    <Modal
      variant="bare"
      className="ww-deposit-warning ww-deposit-sheet ww-pick-tag"
      label="Pick your tag"
      onClose={props.onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={props.onClose} />
      </div>
      <span className="ww-pick-tag__icon">
        <Icon name="user-search" size={32} color="#fff" />
      </span>
      <GradientText size={24} weight={700}>
        Pick your tag
      </GradientText>
      <div className="ww-choose-name__routes" role="radiogroup" aria-label="Pick your tag">
        <button
          type="button"
          role="radio"
          aria-checked={!own}
          className="zkm-btn-reset ww-choose-name__route ww-pick-tag__option"
          onClick={() => setOwn(false)}
        >
          <span className="ww-choose-name__dot" />
          <span>
            Random tag
            <small>
              We pick one for you. It’s free, and you can change it later when available.
            </small>
          </span>
          <b>Free</b>
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={own}
          className="zkm-btn-reset ww-choose-name__route ww-pick-tag__option"
          onClick={() => setOwn(true)}
        >
          <span className="ww-choose-name__dot" />
          <span>
            Choose your own
            <small>Pick the tag people pay you at. Send {PAY_PRICE} with your first deposit.</small>
          </span>
          <b>{PAY_PRICE}</b>
          <span className="ww-pick-tag__hint">
            <strong>✦ Used zk.money before?</strong>
            Pick a tag, then verify your old wallet to get it for free.
          </span>
        </button>
      </div>
      <PrimaryGradientButton
        title="Continue"
        testId="pick-tag-continue"
        onClick={own ? props.onChooseOwn : props.onRandom}
      />
    </Modal>
  )
}

/** An own tag, claimed at the paid price: register it with the deposit, or verify as a past user. */
function ReservedTagModal(props: {
  tag: string
  onRegister: () => void
  onVerify: () => void
  onClose: () => void
}) {
  return (
    <Modal
      variant="bare"
      className="ww-deposit-warning ww-deposit-sheet ww-pick-tag"
      label={`You’re @${props.tag}`}
      onClose={props.onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={props.onClose} />
      </div>
      <span className="ww-pick-tag__icon">
        <Icon name="check-seal" size={32} color="#fff" />
      </span>
      <GradientText size={24} weight={700}>
        You’re @{props.tag}
      </GradientText>
      <TagCard tag={props.tag} />
      <p className="ww-pick-tag__note">
        Register @{props.tag} with your first deposit ({PAY_PRICE}), or free if you used zk.money
        before.
      </p>
      <PrimaryGradientButton
        title={`Register @${props.tag}`}
        testId="reserved-tag-register"
        onClick={props.onRegister}
      />
      <PrimaryGradientButton
        title="Verify as past zk.money user"
        buttonStyle="dark"
        testId="reserved-tag-verify"
        onClick={props.onVerify}
      />
      <button type="button" className="zkm-btn-reset ww-deposit__link" onClick={props.onClose}>
        Later
      </button>
    </Modal>
  )
}

/** Proves a past zk.money wallet, then re-claims `tag` at the free price before its broadcast. */
function VerifyPastUserModal(props: { tag: string; onBack: () => void; onClose: () => void }) {
  const check = usePastUserCheck()
  const { obsidionAccount } = useAccountContext()
  const { obsidionWallet } = useAztecContext()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const { step, error: checkError } = check.state
  const confirmed = step === "confirmed"
  const checking = step !== "connect" && !confirmed && !checkError

  const claim = async () => {
    if (!obsidionAccount || !obsidionWallet) return
    setBusy(true)
    setError(undefined)
    try {
      await chooseOwnName(props.tag, obsidionAccount, obsidionWallet, true)
      rememberRegistrationRoute(props.tag, "past_user")
      fireOnboardingEvent("name_route_chosen", { route: "past_user" })
      props.onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }

  return (
    <Modal
      variant="bare"
      className="ww-deposit-warning ww-deposit-sheet ww-pick-tag"
      label="Verify you used zk.money before"
      onClose={busy || checking ? undefined : props.onClose}
    >
      <div className="ww-deposit-warning__back">
        <TopNavIconButton
          icon="chevron-left"
          ariaLabel="Back"
          onClick={busy || checking ? undefined : props.onBack}
        />
      </div>
      <div className="ww-deposit-warning__close">
        <TopNavIconButton
          icon="x"
          ariaLabel="Close"
          onClick={busy || checking ? undefined : props.onClose}
        />
      </div>
      <span className="ww-pick-tag__icon">
        <Icon name="key" size={32} color="#fff" />
      </span>
      <GradientText size={24} weight={700}>
        Verify you used zk.money before
      </GradientText>
      <span className="ww-choose-name__steps ww-pick-tag__steps">
        <PastUserSteps check={check} />
      </span>
      {error && (
        <p className="ww-invite__error" role="alert">
          {error}
        </p>
      )}
      <PrimaryGradientButton
        title={
          confirmed ? `Claim @${props.tag} for free` : checking ? "Checking…" : check.startLabel
        }
        testId="verify-past-user"
        isDisabled={checking || check.connecting}
        isLoading={busy}
        onClick={confirmed ? () => void claim() : check.start}
      />
      <p className="ww-invite-modal-foot">
        {confirmed
          ? "Registered when your first deposit lands."
          : "Your old address never leaves your browser."}
      </p>
    </Modal>
  )
}

function TagCard({ tag }: { tag: string }) {
  return (
    <div className="ww-pick-tag__card">
      <img className="ww-pick-tag__glow" src={tagCardGlow} alt="" />
      <img className="ww-pick-tag__coins" src={tagCardCoins} alt="" />
      <span className="ww-pick-tag__card-text">
        Friends pay you at
        <span>
          <b>@{tag}</b>.zk.money
        </span>
      </span>
    </div>
  )
}

/** Reveals a random tag kept at signup, once its passkey exists. */
function TagWelcomeModal(props: {
  tag: string
  total: string
  onDeposit: () => void
  onClose: () => void
}) {
  return (
    <Modal
      variant="bare"
      className="ww-deposit-warning ww-deposit-sheet ww-pick-tag"
      label={`You’re @${props.tag}`}
      onClose={props.onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={props.onClose} />
      </div>
      <span className="ww-pick-tag__icon">
        <Icon name="person" size={32} color="#fff" />
      </span>
      <GradientText size={24} weight={700}>
        You’re @{props.tag}
      </GradientText>
      <TagCard tag={props.tag} />
      <p className="ww-pick-tag__note">
        You can now get paid to <b>@{props.tag}.zk.money</b>. Deposit at least {props.total} to
        activate your account.
      </p>
      <PrimaryGradientButton
        title={`Deposit ${props.total} to activate`}
        testId="tag-welcome-deposit"
        onClick={() => {
          props.onClose()
          props.onDeposit()
        }}
      />
      <button type="button" className="zkm-btn-reset ww-deposit__link" onClick={props.onClose}>
        Later
      </button>
    </Modal>
  )
}

/** Home before any account: the passkey follows the tag pick. */
export function ActivationDraft(props: { onKeep: () => void; onChooseOwn: () => void }) {
  const open = usePicking()
  const steps = activationSteps({ confirmed: false, deposited: false })
  return (
    <ActivationSteps
      testId="activation-draft"
      steps={steps}
      detail={{
        cypherpunk: "You showed up for private payments. That is step one, honestly.",
        tag: TAG_PITCH,
        deposit: depositPitch(RANDOM_TAG_DEPOSIT),
      }}
      current={<TagHero onPick={() => setPicking(true)} />}
    >
      {open && (
        <PickTagModal
          onClose={() => setPicking(false)}
          onRandom={() => {
            setPicking(false)
            props.onKeep()
          }}
          onChooseOwn={() => {
            setPicking(false)
            props.onChooseOwn()
          }}
        />
      )}
    </ActivationSteps>
  )
}

/** Home's lead while the tag is pending: the steps done, the one at hand, and what remains. */
export function ActivationHome() {
  const navigate = useNavigate()
  const open = useOpenRegistration()
  const confirmed = useRegistrationTagConfirmed(open?.record ?? null)
  const ask = useRegistrationAsk()
  const terms = useRegistrationTerms(open?.record.account, open?.record.tag)
  const pick = usePicking()
  const [own, setOwn] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [welcomed, setWelcomed] = useState(false)
  if (!open || open.stage === "failed") return null
  const { record } = open
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const steps = activationSteps({
    confirmed,
    deposited: !depositOwed(open.stage),
    ticket: registrationOffer(terms).funding === "paylink",
  })
  // Whole dollars read as "$5", as the deposit screen's ask does.
  const total =
    ask?.total === undefined
      ? RANDOM_TAG_DEPOSIT
      : formatDepositDue(ask.total, decimals).replace(/\.00$/, "")

  return (
    <ActivationSteps
      testId="activation-home"
      steps={steps}
      detail={{
        cypherpunk: "You showed up for private payments. That is step one, honestly.",
        tag: confirmed ? `Get paid at @${record.tag}.zk.money.` : TAG_PITCH,
        deposit: depositPitch(total),
      }}
      current={
        <SecureNameNoticeCard
          ask={(note) =>
            confirmed ? (
              <StepHero
                step={3}
                title={TITLES.deposit}
                body={
                  <>
                    {ask?.total !== undefined && ask.remaining !== undefined
                      ? `${formatDepositSeen(
                          ask.seen,
                          decimals,
                        )} of ${total} received. Deposit at least ${formatDepositDue(
                          ask.remaining,
                          decimals,
                        )} more to activate your account.`
                      : depositPitch(total)}
                    {note && <span className="ww-activation__note">{note}</span>}
                  </>
                }
                cta={
                  <button
                    type="button"
                    className="zkm-btn-reset ww-activation__cta"
                    data-testid="activation-deposit"
                    onClick={() => navigate("/deposit")}
                  >
                    Deposit {total}
                    <Icon name="arrow-right" size={14} />
                  </button>
                }
              />
            ) : (
              <TagHero onPick={() => setPicking(true)} />
            )
          }
        />
      }
    >
      {pick && !confirmed && registrationRouteFor(record.tag) === "paid" && (
        <ReservedTagModal
          tag={record.tag}
          onClose={() => setPicking(false)}
          onRegister={() => {
            setPicking(false)
            confirmRegistrationTag(record)
            navigate("/deposit")
          }}
          onVerify={() => {
            setPicking(false)
            setVerifying(true)
          }}
        />
      )}
      {verifying && (
        <VerifyPastUserModal
          tag={record.tag}
          onBack={() => {
            setVerifying(false)
            setPicking(true)
          }}
          onClose={() => setVerifying(false)}
        />
      )}
      {!welcomed && tagWelcomeFor(record.tag) && (
        <TagWelcomeModal
          tag={record.tag}
          total={total}
          onDeposit={() => navigate("/deposit")}
          onClose={() => {
            clearTagWelcome()
            setWelcomed(true)
          }}
        />
      )}
      {pick && !confirmed && registrationRouteFor(record.tag) !== "paid" && (
        <PickTagModal
          onClose={() => setPicking(false)}
          onRandom={() => {
            setPicking(false)
            confirmRegistrationTag(record)
          }}
          onChooseOwn={() => {
            setPicking(false)
            setOwn(true)
          }}
        />
      )}
      {own && (
        <ChooseNameSheet
          tag={record.tag}
          closeLabel="Cancel"
          onBack={() => {
            setOwn(false)
            setPicking(true)
          }}
          onClose={() => setOwn(false)}
        />
      )}
    </ActivationSteps>
  )
}
