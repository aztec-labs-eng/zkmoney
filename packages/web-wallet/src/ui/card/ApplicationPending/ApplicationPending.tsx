import { PageHeader, StepTracker } from "@obsidion/web-ds"
import card from "@obsidion/wallet-features/card/card.copy"

/** The application waits for the provider. The snapshot poll moves the tab on when it decides. */
export function ApplicationPending() {
  return (
    <>
      <PageHeader title={card.pending.title} />
      <p>{card.pending.lead}</p>
      <StepTracker
        label={card.pending.title}
        progress=""
        steps={[
          { label: card.pending.sent, state: "done" },
          { label: card.pending.review, detail: card.pending.inProgress, state: "current" },
        ]}
      />
    </>
  )
}
