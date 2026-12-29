import { WalletError } from "@obsidion/core/errors"
import { PHONE_STEPS_COPY } from "@obsidion/passkey-web"
import { protectionLevel } from "@obsidion/wallet-features/identity/protectionLevel"
import { useContext, useState, type ReactNode } from "react"
import type { InviteNotice } from "../../registration/TagAvailabilityNotes/TagAvailabilityNotes"
import { formatUnits } from "viem"
import { depositOwed, NO_SERVICE, serviceStatus } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  GradientHeroCard,
  GradientSpinner,
  Icon,
  TopNavIconButton,
  type IconName,
} from "@obsidion/web-ds"
import { createPortal } from "react-dom"
import { nextTheme, type Theme } from "../../../platform/storage/theme"
import { HeaderSlot } from "../../shell/AppShell/headerSlot"
import { BrandLockup } from "../../parts/BrandLockup"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { reservedUntil } from "@obsidion/front-core/headless"
import { useAnalytics } from "../../../lib/analytics"
import { PASSKEYS_DOCS_URL } from "../../../lib/links"
import pastUserArt from "../../../assets/onboarding/past-user-banner.webp"
import { usdFigure, shortL1Addr } from "../../parts/format"
import {
  ACTIVATION_STEP_COUNT,
  activationStepNumber,
  activationSteps,
  activationStepsLeft,
  type ActivationStep,
} from "@obsidion/wallet-features/onboarding/activationSteps"
import type { SignupPasskey } from "@obsidion/wallet-features/flows/onboarding/signupTransition"
import signupCopy from "@obsidion/wallet-features/onboarding/steps/SignupBackup/SignupBackup.copy"
import { selectAccountPasskeys } from "../../../app/signupBackup"
import { signupPasskeyRow } from "../steps/SignupBackup/signupPasskeyRow"
import { PAY_PRICE } from "../../deposit/ChooseNameSheet/ChooseNameSheet"
import { chooseOwnName } from "@obsidion/wallet-features/flows/registration/chooseOwnName"
import { claimChosenName } from "@obsidion/wallet-features/flows/onboarding/oxideOnboarding"
import { openActivationHomeFlow } from "@obsidion/wallet-features/flows/onboarding/activationHomeFlow"
import { registrationGone } from "@obsidion/wallet-features/flows/registration/openRegistration"
import { OwnTagSheet } from "../OwnTagSheet/OwnTagSheet"
import { usePastUserCheck } from "@obsidion/wallet-features/flows/registration/usePastUserCheck"
import { selectRegistrationAsk } from "@obsidion/wallet-features/registration/registrationAskView"
import {
  formatDepositDue,
  formatDepositSeen,
} from "@obsidion/wallet-features/registration/depositAmounts"
import { askedTotal, askRules } from "../../../app/askRules"
import { pastUserPickFree } from "@obsidion/wallet-features/registration/pastUser"
import { registrationOffer } from "@obsidion/wallet-features/registration/registrationAsk"
import { useRegistrationTerms } from "@obsidion/wallet-features/flows/registration/useRegistrationTerms"
import {
  useOpenRegistration,
  useRegistrationTagConfirmed,
} from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { useDepositTokensRead } from "@obsidion/wallet-features/flows/sipa/useDepositTokens"
import { SecureNameNoticeCard } from "../SecureNameNoticeCard/SecureNameNoticeCard"
import { VerifyPastUserModal } from "../../registration/VerifyPastUserModal/VerifyPastUserModal"
import { DepositScreen } from "../../deposit/DepositScreen/DepositScreen"
import { useSession } from "../../../session/session"
import { fmt } from "../../../lib/fmt"
import { ModalSteps } from "../../parts/Modal"
import { useScreenFlow } from "../../parts/useScreenFlow"
import flowStyles from "../../parts/flow/flow.module.css"
import copy from "@obsidion/wallet-features/onboarding/ActivationHome/ActivationHome.copy"

/** The chosen-name claim under this build's asks. */
const claimName = claimChosenName(askRules)

// A drawn tag is free, so its deposit is the earned-tag total.
const RANDOM_TAG_DEPOSIT = usdFigure(formatUnits(askedTotal("earned_tag"), 18))
const PAID_TAG_DEPOSIT = usdFigure(formatUnits(askedTotal("standard"), 18))
const TITLES: Record<ActivationStep["id"], string> = copy.titles
const tagPitch = (steps: ActivationStep[]) =>
  activationStepsLeft(steps) === 1 ? copy.tagPitchOne : copy.tagPitch
const PASSKEY_PITCH = copy.passkeyPitch
const depositPitch = (amount: string) => fmt(copy.depositPitch, { amount })

const THEME_ICONS: Record<Theme, IconName> = { dark: "moon", light: "sun" }

/**
 * The draft's controls in the shell's top bar: the theme switch, and the way out that drops the
 * draft, Log out on a desktop and the logo on a phone.
 */
function DraftActions({ onLogOut }: { onLogOut: () => void }) {
  const { page } = useSession()
  const { lead, end } = useContext(HeaderSlot)
  const phone = usePhoneLayout()
  const next = nextTheme(useStore(page.theme.current))
  return (
    <>
      {end &&
        createPortal(
          <>
            <TopNavIconButton
              variant="outline"
              icon={THEME_ICONS[next]}
              ariaLabel={copy.theme[next]}
              onClick={() => page.theme.set(next)}
            />
            {!phone && (
              <TopNavIconButton
                variant="outline"
                icon="logout"
                iconSize={18}
                ariaLabel={copy.logOut}
                onClick={onLogOut}
              />
            )}
          </>,
          end,
        )}
      {lead && createPortal(<BrandLockup ariaLabel={copy.logOut} onClick={onLogOut} />, lead)}
    </>
  )
}

/**
 * The welcome card: done steps and the ones after it as rows, the current step as `current`.
 * `detail` is each row's second line.
 */
function ActivationSteps(props: {
  testId: string
  tag: string
  /** Beside the tag while it can still change. */
  tagActions?: ReactNode
  /** Replaces the lede under the tag; null drops it, once nothing is left to do. */
  subtitle?: string | null
  steps: ActivationStep[]
  detail: Record<ActivationStep["id"], string>
  /** A past user's old wallet checked out: a chip under the tag says so, and names it when known. */
  verified?: { account?: string }
  /** Under the block, at its width: the past-user offer, not tied to the account yet. */
  below?: ReactNode
  /** Under the passkey step once it is done. */
  passkeys?: ReactNode
  current: ReactNode
  children?: ReactNode
}) {
  const at = props.steps.findIndex((step) => !step.done)
  const section = (
    <section className="ww-activation" data-testid={props.testId}>
      <header className="ww-activation__head">
        <div className="ww-activation__title">
          <h2 className="ww-activation__welcome">
            {copy.welcome}
            <br />
            <span key={props.tag} className="ww-tag-swap">
              {fmt(copy.tag, { tag: props.tag })}
            </span>
          </h2>
          {props.tagActions && (
            <span className="ww-activation__tag-actions">{props.tagActions}</span>
          )}
        </div>
        {props.verified && (
          <span className="ww-activation__verified" data-testid="activation-past-user-verified">
            <Icon name="check-circle" size={14} />
            <span className="ww-activation__verified-text">
              <span>
                <span>{copy.pastUser.verifiedTitle}</span>
                {props.verified.account && (
                  <span className="ww-activation__verified-address">
                    {shortL1Addr(props.verified.account)}
                  </span>
                )}
              </span>
            </span>
          </span>
        )}
        {props.subtitle !== null && (
          <p className="ww-activation__lede">{props.subtitle ?? tagPitch(props.steps)}</p>
        )}
      </header>
      <div className="ww-activation__list">
        {props.steps.map((step, i) =>
          i === at ? (
            <div key={step.id}>{props.current}</div>
          ) : (
            <div key={step.id} className="ww-activation__step" data-step-done={step.done}>
              {step.id === "passkey" && props.passkeys ? (
                props.passkeys
              ) : (
                <>
                  {step.done && <Icon name="check-circle" size={24} color="var(--accent-green)" />}
                  <span>
                    {!step.done && (
                      <span className="ww-activation__eyebrow">
                        {fmt(copy.stepOf, {
                          step: activationStepNumber(step.id),
                          count: ACTIVATION_STEP_COUNT,
                        })}
                      </span>
                    )}
                    <b>{TITLES[step.id]}</b>
                    <span>{props.detail[step.id]}</span>
                  </span>
                </>
              )}
            </div>
          ),
        )}
      </div>
    </section>
  )
  // The modals sit outside the section: its entry transform and size container would trap a
  // sheet that drops out of the top layer, such as under RainbowKit's modal.
  return (
    <>
      {props.below ? (
        <div className="ww-activation-stack">
          {section}
          {props.below}
        </div>
      ) : (
        section
      )}
      {props.children}
    </>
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
            {fmt(copy.stepOf, {
              step: activationStepNumber(props.step),
              count: ACTIVATION_STEP_COUNT,
            })}
          </span>
        }
        title={props.title}
        subtitle={props.body}
        footer={props.cta}
      />
    </div>
  )
}

/** Shuffle and own-tag chips beside the drawn tag. */
function TagActions(props: {
  tag: string
  free: boolean
  onChooseOwn: () => void
  onReroll: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  return (
    <>
      <button
        type="button"
        className="zkm-btn-reset ww-activation__chip"
        data-testid="activation-reroll-tag"
        aria-label={fmt(copy.rerollLabel, { tag: props.tag })}
        disabled={busy}
        onClick={() => {
          setBusy(true)
          void props.onReroll().finally(() => setBusy(false))
        }}
      >
        <Icon name="refresh" size={12} />
        {copy.reroll}
      </button>
      <button
        type="button"
        className="zkm-btn-reset ww-activation__chip"
        data-testid="activation-choose-own"
        onClick={props.onChooseOwn}
      >
        {props.free ? copy.chooseOwnFree : fmt(copy.chooseOwnPaid, { price: PAY_PRICE })}
      </button>
    </>
  )
}

function PasskeyHero(props: { onCreate: () => void }) {
  return (
    <StepHero
      step="passkey"
      title={TITLES.passkey}
      body={PASSKEY_PITCH}
      cta={
        <div className="ww-activation__cta-row">
          <button
            type="button"
            className="zkm-btn-reset ww-activation__cta"
            data-testid="activation-create-passkey"
            onClick={props.onCreate}
          >
            {copy.addPasskey}
            <Icon name="key" size={14} />
          </button>
          <a
            className="ww-activation__docs"
            data-testid="activation-passkeys-docs"
            href={`${PASSKEYS_DOCS_URL}#${PHONE_STEPS_COPY.local.docs.anchor}`}
            target="_blank"
            rel="noreferrer"
          >
            {PHONE_STEPS_COPY.local.docs.label}
            <Icon name="arrow-square-out" size={12} color="currentColor" />
          </a>
        </div>
      }
    />
  )
}

/** A passkey's row text: where it lives, then how far it reaches. */
function PasskeyText(props: { passkey: SignupPasskey }) {
  const row = signupPasskeyRow(props.passkey)
  return (
    <span>
      <b>{row.name}</b>
      {row.detail && <span>{row.detail}</span>}
    </span>
  )
}

/** The account's passkeys under the done passkey step: the sign-up one, then its backup or a gap. */
function AccountPasskeys(props: {
  root: SignupPasskey
  backup?: SignupPasskey
  /**
   * The tag the account claims, and the other one its backup was made for, which can't open the
   * account on a new device.
   */
  tag: string
  staleFor?: string
  /** Absent after the claim, where a backup waits for the account to be active. */
  onAddBackup?: () => void
}) {
  const staleFor = props.backup && props.staleFor
  const stale = staleFor !== undefined
  const poor =
    !props.backup &&
    protectionLevel({ passkeys: 1, deviceBound: props.root.deviceBound }) === "poor"
  return (
    <div className="ww-activation__keys" data-testid="activation-passkeys">
      <div className="ww-activation__key">
        <Icon name="check-circle-fill" size={24} color="var(--accent-green)" />
        <PasskeyText passkey={props.root} />
      </div>
      <div
        className="ww-activation__key"
        data-missing={!props.backup || stale || undefined}
        data-testid={stale ? "activation-backup-stale" : undefined}
      >
        {props.backup && !stale ? (
          <Icon name="check-circle-fill" size={24} color="var(--accent-green)" />
        ) : poor || stale ? (
          <Icon name="alert-fill" size={24} color="var(--accent-warning)" />
        ) : (
          <Icon name="passkey" size={24} color="var(--text-secondary)" />
        )}
        {props.backup && !stale ? (
          <PasskeyText passkey={props.backup} />
        ) : (
          <span>
            <b>{signupCopy.accountReady.backup}</b>
            <span>
              {staleFor !== undefined
                ? fmt(props.onAddBackup ? copy.backupStale : copy.backupStaleClaimed, {
                    old: staleFor,
                    tag: props.tag,
                  })
                : props.onAddBackup
                ? copy.backupMissing
                : copy.backupLater}
            </span>
          </span>
        )}
        {(!props.backup || stale) && props.onAddBackup && (
          <button
            type="button"
            className="zkm-btn-reset ww-activation__chip"
            data-testid="activation-add-backup"
            onClick={props.onAddBackup}
          >
            <Icon name="plus" size={12} />
            {copy.addBackup}
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * The deposit step's button. It activates the account, and names the deposit while a claim holds
 * the tag.
 */
function ActivateButton(props: { amount?: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="zkm-btn-reset ww-activation__cta"
      data-testid="activation-deposit"
      onClick={props.onClick}
    >
      {props.amount ? fmt(copy.deposit, { amount: props.amount }) : copy.activate}
      <Icon name="arrow-right" size={14} />
    </button>
  )
}

/** The past-user offer under the block, until the old wallet checks out. */
function PastUserBanner() {
  const session = useSession()
  const { pastUser } = session
  const { step, error } = usePastUserCheck(session).state
  const checking = (step === "sign" || step === "check") && !error
  return (
    // The whole card verifies; the button's click bubbles up and keeps it keyboard reachable.
    <div className="ww-past-user" onClick={() => pastUser.setOpen(true)}>
      <img className="ww-past-user__art" src={pastUserArt} alt="" />
      <b>{copy.pastUser.title}</b>
      <span>{copy.pastUser.body}</span>
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-past-user__verify"
        data-testid="past-user-verify"
      >
        {checking ? copy.pastUser.checking : copy.pastUser.verify}
        {checking ? <GradientSpinner size={12} /> : <Icon name="wallet" size={14} />}
      </button>
    </div>
  )
}

/** Home before any account: the drawn tag in the header, then the passkey named after it. */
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
  /** The deposit step's button, once the passkey exists: the claim, then the deposit. */
  onActivate: () => void
  onAddBackup: () => void
  /** The passkey this signup made, and its backup, before the account is saved. */
  madePasskey?: SignupPasskey
  madeBackup?: SignupPasskey
  onReroll: () => Promise<void>
  /** Drops the drawn tag and returns to the landing. */
  onLogOut: () => void
}) {
  const { pastUser, device, page } = useSession()
  const tag = props.chosen ?? props.drawn
  const saved = selectAccountPasskeys(useStore(device), page.config.rpId, tag)
  const root = saved.root ?? props.madePasskey
  const backup = saved.backup ?? props.madeBackup
  const verifying = useStore(pastUser.state, (s) => s.open)
  // A past user's proof is spent only at the claim, so every pick before it is free.
  const verified = useStore(pastUser.state, (s) => s.verified)
  const free = pastUserPickFree(verified)
  // A chosen name is paid unless it is the drawn one kept, or a past user's.
  const earned = pastUserPickFree(verified, props.chosen) || props.chosen === props.drawn
  const steps = activationSteps({ account: root !== undefined, deposited: false })
  const deposit = depositPitch(props.chosen && !earned ? PAID_TAG_DEPOSIT : RANDOM_TAG_DEPOSIT)
  const pick = () => {
    if (!props.chosen) props.onKeep()
  }
  // Every choice stays open until the claim: a cancelled ceremony leaves them all here.
  return (
    <>
      <DraftActions onLogOut={props.onLogOut} />
      <ActivationSteps
        testId="activation-draft"
        tag={tag}
        tagActions={
          <TagActions
            tag={tag}
            free={free}
            onChooseOwn={props.onChooseOwn}
            onReroll={props.onReroll}
          />
        }
        steps={steps}
        detail={{ passkey: PASSKEY_PITCH, deposit }}
        passkeys={
          root && (
            <AccountPasskeys
              root={root}
              backup={backup}
              tag={tag}
              staleFor={saved.staleFor}
              onAddBackup={() => {
                // The backup is made under the tag shown, which a refused pick may not have kept.
                pick()
                props.onAddBackup()
              }}
            />
          )
        }
        subtitle={verified && copy.pastUser.verifiedBody}
        verified={verified && { account: verified.account }}
        below={!verified && <PastUserBanner />}
        current={
          <>
            {props.notice?.kind === "error" && (
              <p className="ww-invite__error" role="alert">
                {props.notice.message}
              </p>
            )}
            {root ? (
              <StepHero
                step="deposit"
                title={TITLES.deposit}
                body={deposit}
                cta={
                  <ActivateButton
                    onClick={() => {
                      pick()
                      props.onActivate()
                    }}
                  />
                }
              />
            ) : (
              <PasskeyHero
                onCreate={() => {
                  pick()
                  props.onCreate()
                }}
              />
            )}
          </>
        }
      >
        {verifying && <VerifyPastUserModal claim={claimName} onChoose={props.onChooseOwn} />}
      </ActivationSteps>
    </>
  )
}

/** Home's lead while the account is unfunded: the passkey done and the deposit at hand. */
export function ActivationHome() {
  const session = useSession()
  const analytics = useAnalytics()
  const open = useOpenRegistration(session)
  const confirmed = useRegistrationTagConfirmed(session, open?.record ?? null)
  const ask = useStore(session.registrationAsk, (facts) =>
    selectRegistrationAsk(facts, session.page.platform.registrationAsks.admissionRules),
  )
  const terms = useRegistrationTerms(session, open?.record?.account, open?.record?.tag)
  const verified = useStore(session.pastUser.state, (s) => s.verified)
  const verifying = useStore(session.pastUser.state, (s) => s.open)
  const named = useStore(session.identity, (view) => Boolean(view.value?.handle))
  const free = usePastUserCheck(session).state.step === "confirmed"
  const unlocked = useStore(session.account ?? NO_SERVICE, serviceStatus) === "ready"
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const [own, setOwn] = useState(false)
  const nowMs = useStore(session.page.wallClock)
  const asked = useStore(session.page.depositSheet)
  const askDeposit = session.page.depositSheet.set
  const flow = useScreenFlow(session, (latest) =>
    openActivationHomeFlow({
      session: latest(),
      front: latest().page.signupFront(latest().page),
      asked: latest().page.depositSheet,
      gone: registrationGone(latest()),
      path: () => window.location.pathname,
      now: () => latest().page.wallClock.get(),
      report: (e) => latest().page.platform.errors.report(e, "registration:deposit"),
    }),
  )
  // The page's overlay holds its loader while the re-sign runs.
  const renewing = useStore(flow.state, (s) => s.renewing)
  const depositTokens = useDepositTokensRead(session, "registration")
  const device = useStore(session.device)
  // A registered account hosts the past-user check here, opened by a link to it: it earns the paylink.
  if (!open)
    return verifying && named ? (
      <VerifyPastUserModal registered claim={claimName} onChoose={() => setOwn(true)} />
    ) : null
  // Unknown while the withdrawals load: Home waits rather than ask for a deposit already funded.
  if (open.stage === undefined || open.stage === "failed") return null
  const { record } = open
  const { route } = record
  const { root, backup, staleFor } = selectAccountPasskeys(
    device,
    session.page.config.rpId,
    record.tag,
  )
  const pastUser = route === "past_user"
  const verifiedAccount = verified?.tag === record.tag ? verified.account : undefined
  const decimals = tokenDecimalsForNetwork(session.page.config.network)
  // A paid tag waiting on activation: a past-user pass makes it free.
  const paidPending = route === "paid" && !confirmed
  const deposited = !depositOwed(open.stage)
  const steps = activationSteps({
    account: true,
    deposited,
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
      tag={record.tag}
      subtitle={deposited ? null : pastUser ? copy.pastUser.verifiedBody : undefined}
      steps={steps}
      detail={{
        passkey: PASSKEY_PITCH,
        deposit: depositPitch(total),
      }}
      passkeys={
        root && <AccountPasskeys root={root} backup={backup} tag={record.tag} staleFor={staleFor} />
      }
      verified={pastUser ? { account: verifiedAccount } : undefined}
      below={paidPending && <PastUserBanner />}
      current={
        <SecureNameNoticeCard
          ask={(note) => (
            <StepHero
              step="deposit"
              title={TITLES.deposit}
              body={
                <>
                  {ask?.total !== undefined && ask.remaining !== undefined
                    ? fmt(copy.depositProgress, {
                        seen: formatDepositSeen(ask.seen, decimals),
                        total,
                        remaining: formatDepositDue(ask.remaining, decimals),
                      })
                    : depositPitch(total)}
                  {note && <span className="ww-activation__note">{note}</span>}
                </>
              }
              cta={
                <ActivateButton
                  amount={
                    !reservedUntil(terms, nowMs)
                      ? undefined
                      : ask?.total !== undefined && ask.remaining !== undefined
                      ? formatDepositDue(ask.remaining, decimals).replace(/\.00$/, "")
                      : total
                  }
                  onClick={flow.activate}
                />
              }
            />
          )}
        />
      }
    >
      {asked && !renewing && (depositTokens.tokens || depositTokens.failed) && (
        <ModalSteps hosted label={TITLES.deposit} className={flowStyles.card} dir="fwd">
          <DepositScreen onClose={() => askDeposit(false)} />
        </ModalSteps>
      )}
      {verifying && (
        <VerifyPastUserModal
          tag={paidPending ? record.tag : undefined}
          claim={claimName}
          onChoose={() => setOwn(true)}
        />
      )}
      {own && !verifying && (
        <OwnTagSheet
          free={free}
          current={record.tag}
          submitLabel={free ? copy.claimFree : fmt(copy.makeDeposit, { price: PAY_PRICE })}
          onVerify={() => session.pastUser.setOpen(true)}
          onClose={() => setOwn(false)}
          onPick={async (name) => {
            if (!unlocked || !walletBuilt || !session.account)
              throw new WalletError("wallet.notReady")
            const [obsidionWallet, obsidionAccount] = await Promise.all([
              session.wallet.ready(),
              session.account.ready(),
            ])
            const route = free ? "past_user" : "paid"
            const over = claimName(session, obsidionWallet, free, route)
            await chooseOwnName(session, name, obsidionAccount, over)
            analytics.fireOnboardingEvent("name_route_chosen", {
              route: free ? "past_user" : "pay",
            })
            session.signup.setTagDraft("")
            setOwn(false)
          }}
        />
      )}
    </ActivationSteps>
  )
}
