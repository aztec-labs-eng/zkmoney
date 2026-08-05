import {
  ChoiceCardGroup,
  ConfirmationSheetDetailRow,
  GlassRowCard,
  PrimaryGradientButton,
} from "@obsidion/web-ds"
import type { FlowPlan, SubmissionMode } from "../../../domain"
import { ExpertRow } from "../../../ui/ExpertRow"
import { mockCalldata } from "../flowCopy"

/** Step 2: review the exact action; the self-submit vs relayer choice carries equal weight. */
export function StepReview({
  plan,
  mode,
  onMode,
  onContinue,
}: {
  plan: FlowPlan
  mode: SubmissionMode | null
  onMode: (mode: SubmissionMode) => void
  onContinue: () => void
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <GlassRowCard rowSpacing={10}>
        {plan.details.map((detail) => (
          <ConfirmationSheetDetailRow
            key={detail.label}
            label={detail.label}
            value={detail.value}
          />
        ))}
        <ExpertRow label="Calldata" value={mockCalldata(plan)} />
      </GlassRowCard>
      {plan.submissionChoice && (
        <>
          <span className="zkm-type-card-title">How should it be submitted?</span>
          <ChoiceCardGroup
            columns={2}
            value={mode}
            onChange={(value) => onMode(value as SubmissionMode)}
            options={[
              {
                value: "self",
                title: "Submit it yourself",
                description: "Tip 0. You pay L1 gas from your submission wallet.",
                meta: plan.cost.self,
                icon: "wallet",
              },
              {
                value: "relayer",
                title: "Dispatch via relayer",
                description: "A relayer submits for you, paid by a tip you explicitly authorize.",
                meta: plan.cost.relayer ?? "Tip",
                icon: "send",
              },
            ]}
          />
        </>
      )}
      <PrimaryGradientButton
        title="Looks right, continue to sign"
        isDisabled={plan.submissionChoice && !mode}
        onClick={onContinue}
      />
    </div>
  )
}
