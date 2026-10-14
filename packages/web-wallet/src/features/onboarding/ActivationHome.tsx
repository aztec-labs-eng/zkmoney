import { useState, type ReactNode } from "react"
import type { InviteNotice } from "./steps/TagAvailabilityNotes"
import { useNavigate } from "react-router-dom"
import { formatUnits } from "viem"
import { depositOwed, useAccountContext, useAztecContext } from "@obsidion/front-core"
import {
  GradientHeroCard,
  GradientSpinner,
  GradientText,
  Icon,
  PrimaryGradientButton,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { REGISTRATION_ASK_DEPOSIT_TOTAL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { getConfig } from "../../config/env"
import { fireOnboardingEvent } from "../../lib/analytics"
import pastUserArt from "../../assets/onboarding/past-user-banner.webp"
import pastUserVerifiedArt from "../../assets/onboarding/past-user-banner-verified.webp"
import { Modal } from "../../ui/Modal"
import { shortAddr, usdFigure } from "../../ui/format"
import {
  ACTIVATION_STEP_COUNT,
  TAG_CHOICE,
  activationStepNumber,
  activationSteps,
  type ActivationStep,
} from "./activationSteps"
import { PAY_PRICE } from "./ChooseNameSheet"
import { chooseOwnName } from "./chooseOwnName"
import { OwnTagSheet } from "./OwnTagSheet"
import {
  setVerifyOpen,
  usePastUserCheck,
  usePastUserVerified,
  useVerifyOpen,
} from "./usePastUserCheck"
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
import { saveTagDraft, setPicking, usePicking } from "./tagPick"
import { VerifyPastUserModal } from "./VerifyPastUserModal"

// A drawn tag is free, so its deposit is the earned-tag total.
const RANDOM_TAG_DEPOSIT = usdFigure(formatUnits(REGISTRATION_ASK_DEPOSIT_TOTAL.earned_tag, 18))
const PAID_TAG_DEPOSIT = usdFigure(formatUnits(REGISTRATION_ASK_DEPOSIT_TOTAL.standard, 18))
const TITLES: Record<ActivationStep["id"], string> = {
  tag: "Your zk.money tag",
  passkey: "Create your passkey",
  deposit: "Activate your account",
}
const TAG_PITCH = "Get paid at @tag.zk.money."
const PASSKEY_PITCH = "No password. Syncs across your devices."
const depositPitch = (amount: string) => `Deposit ${amount} or more.`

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
  return `Complete these ${steps.length} steps to use private payments.`
}

/**
 * The welcome card: done steps and the ones after it as rows, the current step as `current`.
 * `detail` is each row's second line.
 */
function ActivationSteps(props: {
  testId: string
  /** Named in the welcome once it is the user's. */
  tag?: string
  steps: ActivationStep[]
  detail: Record<ActivationStep["id"], string>
  /** Replaces a done row's title. */
  titles?: Partial<Record<ActivationStep["id"], string>>
  /** Shown beside a row. */
  beside?: Partial<Record<ActivationStep["id"], ReactNode>>
  current: ReactNode
  children?: ReactNode
}) {
  const at = props.steps.findIndex((step) => !step.done)
  return (
    <section className="ww-activation" data-testid={props.testId}>
      <header className="ww-activation__head">
        <div className="ww-activation__title">
          <h2 className="ww-activation__welcome">
            {props.tag ? (
              <>
                Welcome,{" "}
                <span key={props.tag} className="ww-tag-swap">
                  @{props.tag}
                </span>
              </>
            ) : (
              "Welcome"
            )}
          </h2>
        </div>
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
            <WithPastUser key={step.id} banner={props.beside?.[step.id]}>
              <div className="ww-activation__step" data-step-done={step.done}>
                <Icon
                  name="check-circle"
                  size={24}
                  color={step.done ? "var(--accent-green)" : "var(--text-secondary)"}
                />
                <span>
                  <b>{props.titles?.[step.id] ?? TITLES[step.id]}</b>
                  <span>{props.detail[step.id]}</span>
                </span>
              </div>
            </WithPastUser>
          ),
        )}
      </div>
      {props.children}
    </section>
  )
}

function StepHero(props: {
  step: ActivationStep["id"]
  title: string
  body: ReactNode
  cta: ReactNode
}) {
  return (
    <div className="ww-activation__hero">
      <GradientHeroCard
        avatar={
          <span className="ww-activation__eyebrow">
            Step {activationStepNumber(props.step)} of {ACTIVATION_STEP_COUNT}
          </span>
        }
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
      step="tag"
      title={TITLES.tag}
      body={TAG_PITCH}
      cta={
        <button
          type="button"
          className="zkm-btn-reset ww-activation__cta"
          data-testid="activation-pick-tag"
          onClick={onPick}
        >
          Your zk.money tag
          <Icon name="arrow-right" size={14} />
        </button>
      }
    />
  )
}

/**
 * The drawn tag as the card's subject, re-rolled in place; one button keeps it and a quieter link
 * swaps it for one of the visitor's own.
 */
function DrawnTagHero(props: {
  tag: string
  free: boolean
  onKeep: () => void
  onChooseOwn: () => void
  onReroll: () => Promise<void>
}) {
  return (
    <StepHero
      step="tag"
      title={TITLES.tag}
      body={
        <span className="ww-activation__tag-chip">
          <span key={props.tag} className="ww-activation__tag-name ww-tag-swap">
            <b>@{props.tag}</b>.zk.money
          </span>
          <RerollTag tag={props.tag} onReroll={props.onReroll} />
        </span>
      }
      cta={
        <span className="ww-activation__ctas">
          <button
            type="button"
            className="zkm-btn-reset ww-activation__cta ww-activation__cta--local"
            data-testid="activation-keep-tag"
            aria-label={`Keep @${props.tag}`}
            onClick={props.onKeep}
          >
            Keep this tag
            <Icon name="arrow-right" size={14} />
          </button>
          <button
            type="button"
            className="zkm-btn-reset ww-activation__link"
            data-testid="activation-choose-own"
            onClick={props.onChooseOwn}
          >
            {props.free ? "Choose your own for free" : `Choose your own · ${PAY_PRICE}`}
          </button>
        </span>
      }
    />
  )
}

/** Draws another random tag in place of the shown one. */
function RerollTag(props: { tag: string; onReroll: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      className="zkm-btn-reset ww-activation__reroll"
      data-testid="activation-reroll-tag"
      aria-label={`Swap @${props.tag} for another random tag`}
      title="Another random tag"
      disabled={busy}
      onClick={() => {
        setBusy(true)
        void props.onReroll().finally(() => setBusy(false))
      }}
    >
      <Icon name="refresh" size={16} />
    </button>
  )
}

/** `onChooseOwn` is a verified past user's way to a tag of their own. */
function PasskeyHero(props: { tag: string; onCreate: () => void; onChooseOwn?: () => void }) {
  return (
    <StepHero
      step="passkey"
      title={TITLES.passkey}
      body={
        <>
          {PASSKEY_PITCH}
          {/* <span className="ww-activation__note">
            You can change your tag later, once tag changes open.
          </span> */}
        </>
      }
      cta={
        <span className="ww-activation__ctas">
          <button
            type="button"
            className="zkm-btn-reset ww-activation__cta"
            data-testid="activation-create-passkey"
            onClick={props.onCreate}
          >
            Create passkey
            <Icon name="arrow-right" size={14} />
          </button>
          {props.onChooseOwn && (
            <button
              type="button"
              className="zkm-btn-reset ww-activation__alt"
              data-testid="activation-choose-own"
              onClick={props.onChooseOwn}
            >
              Choose your own tag
              <Icon name="arrow-right" size={14} />
            </button>
          )}
        </span>
      }
    />
  )
}

/** The past-user offer beside a step: Verify until the old wallet checks out, then a welcome back. */
function PastUserBanner(props: { verified: boolean }) {
  const { step, error } = usePastUserCheck().state
  const checking = (step === "sign" || step === "check") && !error
  return (
    // The whole card verifies; the button's click bubbles up and keeps it keyboard reachable.
    <div
      className="ww-past-user"
      data-verified={props.verified || undefined}
      onClick={props.verified ? undefined : () => setVerifyOpen(true)}
    >
      <img
        className="ww-past-user__art"
        src={props.verified ? pastUserVerifiedArt : pastUserArt}
        alt=""
      />
      <b>{props.verified ? "Verified as past zk.money user" : "Used the old zk.money?"}</b>
      <span>
        {props.verified
          ? "Welcome back old friend, activate your account to continue."
          : "Verify your old wallet and pick your own tag for free."}
      </span>
      {!props.verified && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-past-user__verify"
          data-testid="past-user-verify"
        >
          {checking ? "Checking…" : "Verify"}
          {checking ? <GradientSpinner size={12} /> : <Icon name="wallet" size={12} />}
        </button>
      )}
    </div>
  )
}

/** A step with the past-user banner beside it; `bannerFirst` puts the banner on the left. */
function WithPastUser(props: { banner: ReactNode; bannerFirst?: boolean; children: ReactNode }) {
  return (
    <div className="ww-activation__pair" data-banner-first={props.bannerFirst || undefined}>
      {props.children}
      {props.banner}
    </div>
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
      label="Your zk.money tag"
      onClose={props.onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={props.onClose} />
      </div>
      <span className="ww-pick-tag__icon">
        <Icon name="user-search" size={32} color="#fff" />
      </span>
      <GradientText size={24} weight={700}>
        Your zk.money tag
      </GradientText>
      <div className="ww-choose-name__routes" role="radiogroup" aria-label="Your zk.money tag">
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

/** Home before any account: the tag pick, then the passkey named after it. */
export function ActivationDraft(props: {
  /** The tag the claim server drew. */
  drawn: string
  /** The tag picked; the passkey step is next. */
  chosen?: string
  /** Why the last pick was refused, shown over the choice it reopens. */
  notice?: InviteNotice
  onKeep: () => void
  onChooseOwn: () => void
  onCreate: () => void
  onReroll: () => Promise<void>
}) {
  const verifying = useVerifyOpen()
  // Verified and not yet spent: the own tag is free.
  const verified = usePastUserVerified()
  const free = verified !== undefined && verified.tag === undefined
  // A chosen name is paid unless it is the drawn one kept, or this past user's proof earned it.
  const earned =
    free ||
    props.chosen === props.drawn ||
    (verified !== undefined && verified.tag === props.chosen)
  const steps = activationSteps({
    confirmed: props.chosen !== undefined,
    account: false,
    deposited: false,
  })
  return (
    <ActivationSteps
      testId="activation-draft"
      tag={props.chosen ?? (TAG_CHOICE ? undefined : props.drawn)}
      steps={steps}
      detail={{
        tag: props.chosen ? `Get paid at @${props.chosen}.zk.money.` : TAG_PITCH,
        passkey: PASSKEY_PITCH,
        deposit: depositPitch(props.chosen && !earned ? PAID_TAG_DEPOSIT : RANDOM_TAG_DEPOSIT),
      }}
      current={
        <>
          {props.notice?.kind === "error" && (
            <p className="ww-invite__error" role="alert">
              {props.notice.message}
            </p>
          )}
          {props.chosen ? (
            <PasskeyHero tag={props.chosen} onCreate={props.onCreate} />
          ) : !TAG_CHOICE ? (
            // Only a verified past user picks a tag; everyone else keeps the drawn one.
            <WithPastUser banner={<PastUserBanner verified={verified !== undefined} />}>
              <PasskeyHero
                tag={props.drawn}
                onCreate={() => {
                  props.onKeep()
                  props.onCreate()
                }}
                onChooseOwn={free ? props.onChooseOwn : undefined}
              />
            </WithPastUser>
          ) : (
            <WithPastUser banner={<PastUserBanner verified={free} />}>
              <DrawnTagHero
                tag={props.drawn}
                free={free}
                onKeep={props.onKeep}
                onChooseOwn={props.onChooseOwn}
                onReroll={props.onReroll}
              />
            </WithPastUser>
          )}
        </>
      }
    >
      {verifying && (
        <VerifyPastUserModal
          onChoose={props.onChooseOwn}
          onKeepRandom={props.onKeep}
          // Closing the modal leaves step 2's choices in view.
          onPickInstead={TAG_CHOICE ? () => {} : undefined}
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
  const verified = usePastUserVerified()
  const verifying = useVerifyOpen()
  const free = usePastUserCheck().state.step === "confirmed"
  const { obsidionAccount } = useAccountContext()
  const { obsidionWallet } = useAztecContext()
  const [own, setOwn] = useState(false)
  if (!open || open.stage === "failed") return null
  const { record } = open
  const route = registrationRouteFor(record.tag)
  const pastUser = route === "past_user"
  const verifiedAccount = verified?.tag === record.tag ? verified.account : undefined
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  // An own tag is picked once claimed; it is confirmed, and its address broadcast, on activation.
  // Without a tag choice the deposit is next, and its CTA keeps the drawn tag.
  const picked = !TAG_CHOICE || confirmed || route === "paid" || pastUser
  // A paid tag waiting on activation: a past-user pass makes it free.
  const paidPending = route === "paid" && !confirmed
  const steps = activationSteps({
    confirmed: picked,
    account: true,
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
      tag={picked ? record.tag : undefined}
      steps={steps}
      detail={{
        tag: pastUser
          ? `Your own tag, free as a past zk.money user.${
              verifiedAccount ? ` Verified ${shortAddr(verifiedAccount)}.` : ""
            }`
          : picked
          ? `Get paid at @${record.tag}.zk.money.`
          : TAG_PITCH,
        passkey: "",
        deposit: depositPitch(total),
      }}
      titles={pastUser ? { tag: `You’re @${record.tag}` } : undefined}
      beside={{
        // With the tag row hidden, the past-user banner sits beside the passkey.
        [TAG_CHOICE ? "tag" : "passkey"]: pastUser ? (
          <PastUserBanner verified />
        ) : paidPending ? (
          <PastUserBanner verified={false} />
        ) : null,
      }}
      current={
        <SecureNameNoticeCard
          ask={(note) =>
            picked ? (
              <StepHero
                step="deposit"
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
                    onClick={() => {
                      if (!confirmed) confirmRegistrationTag(record)
                      navigate("/deposit")
                    }}
                  >
                    Deposit{" "}
                    {ask?.total !== undefined && ask.remaining !== undefined
                      ? formatDepositDue(ask.remaining, decimals).replace(/\.00$/, "")
                      : total}
                    <Icon name="arrow-right" size={14} />
                  </button>
                }
              />
            ) : (
              <WithPastUser banner={<PastUserBanner verified={free} />}>
                <TagHero onPick={() => (free ? setOwn(true) : setPicking(true))} />
              </WithPastUser>
            )
          }
        />
      }
    >
      {verifying && (
        <VerifyPastUserModal
          tag={paidPending ? record.tag : undefined}
          onChoose={() => setOwn(true)}
          onKeepRandom={picked ? undefined : () => confirmRegistrationTag(record)}
          onPickInstead={picked ? undefined : () => setPicking(true)}
        />
      )}
      {pick && !picked && (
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
      {own && !verifying && (
        <OwnTagSheet
          free={free}
          current={record.tag}
          submitLabel={free ? "Claim for free" : `Add ${PAY_PRICE} to my deposit`}
          onVerify={() => setVerifyOpen(true)}
          onClose={() => setOwn(false)}
          onPick={async (name) => {
            if (!obsidionAccount || !obsidionWallet)
              throw new Error("The wallet is still starting.")
            await chooseOwnName(name, obsidionAccount, obsidionWallet, free)
            rememberRegistrationRoute(name, free ? "past_user" : "paid")
            fireOnboardingEvent("name_route_chosen", { route: free ? "past_user" : "pay" })
            saveTagDraft("")
            setOwn(false)
          }}
        />
      )}
    </ActivationSteps>
  )
}
