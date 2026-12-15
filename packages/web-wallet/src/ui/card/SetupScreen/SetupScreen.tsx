import { useStore } from "@obsidion/front-core/react"
import { InfoBox, PageHeader, PrimaryGradientButton, StepTracker } from "@obsidion/web-ds"
import card from "@obsidion/wallet-features/card/card.copy"
import { errorWords, setupSteps } from "@obsidion/wallet-features/card/cardSelectors"
import { fmt } from "../../../lib/fmt"
import { useCard } from "../CardContext"
import copy from "./SetupScreen.copy"

const WORDS: Record<string, { label: string; detail: string }> = {
  approved: { label: card.setup.approved, detail: card.setup.approvedSub },
  create: { label: card.setup.create, detail: card.setup.createSub },
  vault: { label: card.setup.vault, detail: card.setup.vaultSub },
  fund: { label: card.setup.fund, detail: card.setup.fundSub },
}

/** Issues the card and sets up its Vault. A retry resumes where the last run stopped. */
export function SetupScreen() {
  const { controller, snapshot } = useCard()
  const action = useStore(controller.action)
  if (!snapshot) return null
  const steps = setupSteps(snapshot)
  const mine = "name" in action && action.name === "setup"
  const busy = mine && action.status === "working"
  const failed = mine && action.status === "failed"
  const stepWords = busy && action.step === "vault" ? copy.vaulting : copy.issuing
  const done = steps.filter((step) => step.state === "done").length
  return (
    <>
      <PageHeader title={card.setup.title} />
      <StepTracker
        label={card.setup.title}
        progress={fmt(copy.progress, { done })}
        steps={steps.map((step) => ({
          label: WORDS[step.id]?.label ?? step.id,
          detail: WORDS[step.id]?.detail,
          state: step.state,
          failed: failed && step.state === "current",
        }))}
      />
      {failed && <InfoBox tone="alert">{errorWords(action.error)}</InfoBox>}
      <PrimaryGradientButton
        title={busy ? stepWords : failed ? card.setup.retry : card.setup.action}
        isLoading={busy}
        isDisabled={busy}
        onClick={() => void controller.setup()}
      />
    </>
  )
}
