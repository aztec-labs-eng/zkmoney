import {
  Callout,
  ConfirmationSheetDetailRow,
  GlassRowCard,
  NumberedStepRow,
  PrimaryGradientButton,
  TitledGlassRowCard,
} from "@obsidion/web-ds"
import type { FlowPlan } from "../../../domain"

/** Step 1: what you'll need, what happens, how long, what it costs, worst case. */
export function StepPrepare({ plan, onContinue }: { plan: FlowPlan; onContinue: () => void }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <TitledGlassRowCard title="What you'll need" rowSpacing={12}>
        {plan.needs.map((need) => (
          <NumberedStepRow key={need} icon="check">
            {need}
          </NumberedStepRow>
        ))}
      </TitledGlassRowCard>
      <TitledGlassRowCard title="What happens" rowSpacing={12}>
        {plan.happens.map((item, i) => (
          <NumberedStepRow key={item} index={i + 1}>
            {item}
          </NumberedStepRow>
        ))}
      </TitledGlassRowCard>
      <GlassRowCard rowSpacing={10}>
        <ConfirmationSheetDetailRow label="How long" value={plan.duration} />
        <ConfirmationSheetDetailRow label="Cost, self-submit" value={plan.cost.self} />
        {plan.cost.relayer && (
          <ConfirmationSheetDetailRow label="Cost, via relayer" value={plan.cost.relayer} />
        )}
      </GlassRowCard>
      <Callout tone="info" title="Worst case">
        {plan.worstCase}
      </Callout>
      <PrimaryGradientButton title="Continue" onClick={onContinue} />
    </div>
  )
}
