import { useState, type ReactNode } from "react"
import type { InviteNotice } from "./steps/TagAvailabilityNotes"
import { formatUnits } from "viem"
import { depositOwed, useAccountContext, useAztecContext } from "@obsidion/front-core"
import { GradientText, GradientSpinner, Icon, PrimaryGradientButton, StatusPill, TopNavIconButton } from "@obsidion/web-ds"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { getConfig } from "../../config/env"
import { fireOnboardingEvent } from "../../lib/analytics"
import { shortL1Addr, usdFigure } from "../../ui/format"
import { ACTIVATION_STEP_COUNT, activationStepNumber, activationSteps, type ActivationStep } from "./activationSteps"
import { PAY_PRICE } from "./ChooseNameSheet"
import { chooseOwnName } from "./chooseOwnName"
import { OwnTagSheet } from "./OwnTagSheet"
import { setVerifyOpen, usePastUserCheck, usePastUserVerified, useVerifyOpen } from "./usePastUserCheck"
import { registrationRouteFor, rememberRegistrationRoute } from "./registrationFunnel"
import { useRegistrationAsk } from "./RegistrationAskLine"
import { formatDepositDue, formatDepositSeen } from "./steps/DepositTermsRows"
import { askedTotal, registrationOffer } from "./registrationAsk"
import { useRegistrationTerms } from "./registrationTerms"
import { confirmRegistrationTag, useOpenRegistration, useRegistrationTagConfirmed } from "./openRegistration"
import { SecureNameNoticeCard } from "./SecureNameNoticeCard"
import { saveTagDraft } from "./tagPick"
import { VerifyPastUserModal } from "./VerifyPastUserModal"
import { DepositScreen } from "../deposit/DepositScreen"

const RANDOM_TAG_DEPOSIT = usdFigure(formatUnits(askedTotal("earned_tag"), 18))
const PAID_TAG_DEPOSIT = usdFigure(formatUnits(askedTotal("standard"), 18))
const PASSKEY_PITCH = "No password. Your passkey syncs across your devices."
const depositPitch = (amount: string) => `Activate your account with a ${amount} deposit.`
type TagChoice = "random" | "past_user" | "paid"

function StepLabel({ step }: { step: ActivationStep["id"] }) {
  return (
    <span className="ww-activation__eyebrow">
      Step {activationStepNumber(step)} of {ACTIVATION_STEP_COUNT}
    </span>
  )
}

function ActivationSteps(props: {
  testId: string
  tag: string
  steps: ActivationStep[]
  content: Record<ActivationStep["id"], ReactNode>
  notice?: InviteNotice
  children?: ReactNode
  onBack?: () => void
}) {
  const at = props.steps.findIndex((step) => !step.done)
  return (
    <section className="ww-activation" data-testid={props.testId}>
      {props.onBack && (
        <span className="ww-activation__back">
          <TopNavIconButton icon="chevron-left" ariaLabel="Back" onClick={props.onBack} />
        </span>
      )}
      <header className="ww-activation__head">
        <h2 className="ww-activation__welcome" title={`Hi, you’re @${props.tag}`}>
          Hi, you’re{" "}
          <GradientText gradient="brand" key={props.tag} className="ww-tag-swap">
            @{props.tag}
          </GradientText>
        </h2>
        <p className="ww-activation__lede">Three steps to your private account.</p>
      </header>
      {props.notice?.kind === "error" && (
        <p className="ww-invite__error" role="alert">
          {props.notice.message}
        </p>
      )}
      <ol className="ww-activation__list">
        {props.steps.map((step, i) => (
          <li
            key={step.id}
            className="ww-activation__row"
            data-step={step.id}
            data-step-state={step.done ? "done" : i === at ? "current" : "pending"}
            aria-current={i === at ? "step" : undefined}
          >
            {props.content[step.id]}
          </li>
        ))}
      </ol>
      {props.children}
    </section>
  )
}

function ChoiceCard(props: {
  selected: boolean
  title: string
  body: ReactNode
  testId: string
  onClick?: () => void
}) {
  const Tag = props.onClick ? "button" : "div"
  return (
    <div className="ww-activation__choice" data-selected={props.selected}>
      <Tag
        className="zkm-btn-reset ww-activation__choice-main"
        {...(props.onClick ? { "type": "button", "aria-pressed": props.selected } : {})}
        onClick={props.onClick}
        data-testid={props.testId}
      >
        <span className="ww-activation__choice-mark" aria-hidden="true">
          {props.selected && <Icon name="check-circle" size={20} color="var(--accent-green)" />}
        </span>
        <b title={props.title}>{props.title}</b>
        <span className="ww-activation__choice-body">{props.body}</span>
      </Tag>
    </div>
  )
}

function TagChoices(props: {
  randomTag?: string
  selected?: TagChoice
  verified: boolean
  free: boolean
  onKeep?: () => void
  onVerify?: () => void
  onChooseOwn?: () => void
}) {
  const { step, error } = usePastUserCheck().state
  const checking = (step === "sign" || step === "check") && !error
  return (
    <>
      <div className="ww-activation__tag-heading">
        <Icon name="user-search" size={24} />
        <div>
          <StepLabel step="tag" />
          <h3>Choose your tag</h3>
        </div>
      </div>
      <div className="ww-activation__choices">
        <ChoiceCard
          selected={props.selected === "random"}
          title={props.randomTag ? `Keep @${props.randomTag}` : "Random tag"}
          body="A random tag, yours for free."
          testId="activation-keep-tag"
          onClick={props.onKeep}
        />
        <ChoiceCard
          selected={props.selected === "past_user"}
          title="Verify OG status"
          body={
            checking ? (
              <span className="ww-activation__choice-checking">
                <GradientSpinner size={12} /> Checking your OG status…
              </span>
            ) : props.verified ? (
              "Verified for a free custom tag."
            ) : (
              "Used zk.money before? Get a free custom tag."
            )
          }
          testId="past-user-verify"
          onClick={props.free ? props.onChooseOwn : props.onVerify}
        />
        <ChoiceCard
          selected={props.selected === "paid"}
          title="Choose your own"
          body={`Pick the custom tag you want for ${props.free ? "free" : PAY_PRICE}.`}
          testId="activation-choose-own"
          onClick={props.onChooseOwn}
        />
      </div>
    </>
  )
}

function StepCard(props: {
  step: ActivationStep["id"]
  done?: boolean
  title: ReactNode
  body?: ReactNode
  action?: string
  onAction?: () => void
  onEdit?: () => void
  testId?: string
}) {
  const Tag = props.onEdit ? "button" : "div"
  return (
    <Tag
      className="zkm-btn-reset ww-activation__action"
      {...(props.onEdit ? { "type": "button", "aria-label": "Change your tag" } : {})}
      onClick={props.onEdit}
      data-testid={props.onEdit ? "activation-edit-tag" : undefined}
    >
      <Icon name={props.step === "tag" ? "user-search" : props.step === "passkey" ? "key" : "tray-deposit"} size={24} />
      <span className="ww-activation__action-copy">
        <StepLabel step={props.step} />
        <b>{props.title}</b>
      </span>
      {props.body && <span className="ww-activation__action-body">{props.body}</span>}
      {props.action && props.onAction ? (
        <PrimaryGradientButton
          title={props.action}
          className="ww-activation__action-cta"
          testId={props.testId}
          onClick={props.onAction}
        />
      ) : (
        <StatusPill
          label={props.done ? "Completed" : "Pending"}
          icon={props.done ? "check-circle" : "clock"}
          labelColor={props.done ? "var(--accent-green)" : "var(--accent-amber)"}
          iconColor={props.done ? "var(--accent-green)" : "var(--accent-amber)"}
          className="ww-activation__status"
        />
      )}
    </Tag>
  )
}

function ChosenTag(props: { tag: string; body?: ReactNode; onEdit?: () => void }) {
  return (
    <StepCard
      step="tag"
      done
      title={
        <>
          Choose your tag <span className="ww-activation__summary-tag">@{props.tag}</span>
        </>
      }
      body={props.body}
      onEdit={props.onEdit}
    />
  )
}

/** Home before a passkey exists. Choices remain editable after a canceled ceremony. */
export function ActivationDraft(props: {
  drawn: string
  chosen?: string
  notice?: InviteNotice
  onKeep: () => void
  onChooseOwn: () => void
  onCreate: () => void
  onBack: () => void
}) {
  const [editingTag, setEditingTag] = useState(false)
  const verifying = useVerifyOpen()
  const verified = usePastUserVerified()
  const free = verified !== undefined && verified.tag === undefined
  const pastUserPick = props.chosen !== undefined && verified?.tag === props.chosen
  const chosen = props.chosen !== undefined
  const selected = !chosen ? undefined : pastUserPick ? "past_user" : props.chosen !== props.drawn ? "paid" : "random"
  const tag = props.chosen ?? props.drawn
  const choosing = !chosen || editingTag
  const keep = () => {
    props.onKeep()
    setEditingTag(false)
  }
  const chooseOwn = () => {
    setEditingTag(false)
    props.onChooseOwn()
  }
  return (
    <ActivationSteps
      testId="activation-draft"
      tag={tag}
      onBack={props.onBack}
      notice={props.notice}
      steps={activationSteps({ tagChosen: !choosing, account: false, deposited: false })}
      content={{
        tag: choosing ? (
          <TagChoices
            randomTag={pastUserPick ? undefined : props.drawn}
            selected={selected}
            verified={verified !== undefined}
            free={free}
            onKeep={pastUserPick ? undefined : keep}
            onVerify={() => setVerifyOpen(true)}
            onChooseOwn={chooseOwn}
          />
        ) : (
          <ChosenTag tag={tag} onEdit={() => setEditingTag(true)} />
        ),
        passkey: (
          <StepCard
            step="passkey"
            title="Save your account"
            body={PASSKEY_PITCH}
            action="Add passkey"
            testId="activation-create-passkey"
            onAction={choosing ? undefined : props.onCreate}
          />
        ),
        deposit: (
          <StepCard
            step="deposit"
            title="Deposit funds"
            body={depositPitch(selected === "paid" && !free ? PAID_TAG_DEPOSIT : RANDOM_TAG_DEPOSIT)}
          />
        ),
      }}
    >
      {verifying && <VerifyPastUserModal onChoose={chooseOwn} onKeepRandom={keep} />}
    </ActivationSteps>
  )
}

/** Home while the saved account is waiting for activation. */
export function ActivationHome() {
  const open = useOpenRegistration()
  const confirmed = useRegistrationTagConfirmed(open?.record ?? null)
  const ask = useRegistrationAsk()
  const terms = useRegistrationTerms(open?.record.account, open?.record.tag)
  const verified = usePastUserVerified()
  const verifying = useVerifyOpen()
  const free = usePastUserCheck().state.step === "confirmed"
  const { obsidionAccount } = useAccountContext()
  const { obsidionWallet } = useAztecContext()
  const [own, setOwn] = useState(false)
  const [depositing, setDepositing] = useState(false)
  if (!open || open.stage === "failed") return (
    <div className="ww-activation__finishing" role="status" data-testid="activation-finishing">
      <GradientSpinner />
      <p>Finishing account setup…</p>
    </div>
  )
  const { record } = open
  const route = registrationRouteFor(record.tag)
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const paidPending = route === "paid" && !confirmed
  const steps = activationSteps({
    tagChosen: true,
    account: true,
    deposited: !depositOwed(open.stage),
    ticket: registrationOffer(terms).funding === "paylink",
  })
  const total =
    ask?.total === undefined ? RANDOM_TAG_DEPOSIT : formatDepositDue(ask.total, decimals).replace(/\.00$/, "")
  const remaining =
    ask?.total !== undefined && ask.remaining !== undefined
      ? formatDepositDue(ask.remaining, decimals).replace(/\.00$/, "")
      : total

  return (
    <ActivationSteps
      testId="activation-home"
      tag={record.tag}
      steps={steps}
      content={{
        tag: (
          <ChosenTag
            tag={record.tag}
            body={
              route === "past_user"
                ? `Your own tag, free as a past zk.money user.${
                    verified?.tag === record.tag ? ` Verified ${shortL1Addr(verified.account)}.` : ""
                  }`
                : undefined
            }
            onEdit={paidPending ? () => setOwn(true) : undefined}
          />
        ),
        passkey: <StepCard step="passkey" done title="Save your account" body="Your passkey is ready." />,
        deposit: (
          <SecureNameNoticeCard
            ask={(note) => (
              <StepCard
                step="deposit"
                title="Deposit funds"
                body={
                  <>
                    {ask?.total !== undefined && ask.remaining !== undefined
                      ? `${formatDepositSeen(
                          ask.seen,
                          decimals,
                        )} of ${total} received. Deposit ${remaining} to activate your account.`
                      : depositPitch(total)}
                    {note && <span className="ww-activation__note">{note}</span>}
                  </>
                }
                action="Add funds"
                testId="activation-deposit"
                onAction={() => {
                  if (!confirmed) confirmRegistrationTag(record)
                  setDepositing(true)
                }}
              />
            )}
          />
        ),
      }}
    >
      {depositing && <DepositScreen onClose={() => setDepositing(false)} />}
      {verifying && <VerifyPastUserModal tag={paidPending ? record.tag : undefined} onChoose={() => setOwn(true)} />}
      {own && !verifying && (
        <OwnTagSheet
          free={free}
          current={record.tag}
          submitLabel={free ? "Claim for free" : `Make my deposit ${PAY_PRICE}`}
          onVerify={() => setVerifyOpen(true)}
          onClose={() => setOwn(false)}
          onPick={async (name) => {
            if (!obsidionAccount || !obsidionWallet) throw new Error("The wallet is still starting.")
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
