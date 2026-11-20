import styles from "./ActivationCard.module.css"
import type { ReactNode } from "react"
import { GradientHeroCard, Icon, TopNavIconButton } from "@obsidion/web-ds"
import { fmt } from "../../../../lib/fmt"
import {
  ACTIVATION_STEP_COUNT,
  activationStepNumber,
  activationStepsLeft,
  type ActivationStep,
} from "../../activationSteps"
import copy from "../ActivationHome.copy"

/**
 * The welcome card: done steps and the ones after it as rows, the current step as `current`.
 * `detail` is each row's second line.
 */
export function ActivationSteps(props: {
  testId: string
  tag: string
  /** Beside the tag while it can still change. */
  tagActions?: ReactNode
  /** Replaces the lede under the tag. */
  subtitle?: string
  steps: ActivationStep[]
  detail: Record<ActivationStep["id"], string>
  /** Shown beside a row. */
  beside?: Partial<Record<ActivationStep["id"], ReactNode>>
  current: ReactNode
  children?: ReactNode
  onBack?: () => void
}) {
  const at = props.steps.findIndex((step) => !step.done)
  return (
    <section className="ww-activation" data-testid={props.testId}>
      {props.onBack && (
        <span className="ww-activation__back">
          <TopNavIconButton icon="chevron-left" ariaLabel={copy.back} onClick={props.onBack} />
        </span>
      )}
      <header className="ww-activation__head">
        <div className="ww-activation__title">
          <h2 className="ww-activation__welcome">
            {copy.welcome}
            <br />
            <span key={props.tag} className="ww-tag-swap">
              {fmt(copy.tag, { tag: props.tag })}
            </span>
          </h2>
          {props.tagActions}
        </div>
        <p className="ww-activation__lede">
          {props.subtitle ??
            (activationStepsLeft(props.steps) === 1 ? copy.tagPitchOne : copy.tagPitch)}
        </p>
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
                  <b>{copy.titles[step.id]}</b>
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

export function StepHero(props: {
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

/** A step with the past-user banner beside it. */
export function WithPastUser(props: { banner: ReactNode; children: ReactNode }) {
  return (
    <div className="ww-activation__pair">
      {props.children}
      {props.banner}
    </div>
  )
}

export function DepositHero(props: {
  body: ReactNode
  note?: ReactNode
  amount: string
  onDeposit: () => void
  explore?: "signup" | "fixture"
}) {
  return (
    <StepHero
      step="deposit"
      title={copy.titles.deposit}
      body={
        <>
          {props.body}
          {props.note && <span className="ww-activation__note">{props.note}</span>}
        </>
      }
      cta={
        <>
          <button
            type="button"
            className="zkm-btn-reset ww-activation__cta"
            data-testid="activation-deposit"
            onClick={props.onDeposit}
          >
            {fmt(copy.deposit, { amount: props.amount })}
            <Icon name="arrow-right" size={14} />
          </button>
          {props.explore && (
            <a className={styles.explore} href={`/?=demo#from-${props.explore}`}>
              {copy.explore}
            </a>
          )}
        </>
      }
    />
  )
}
