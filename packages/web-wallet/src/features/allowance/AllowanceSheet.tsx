import { useEffect } from "react"
import { GradientText, PrimaryGradientButton } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import { ALLOWANCE_SCOPE, ALLOWANCE_TITLE, allowanceView } from "./allowanceView"
import { useMinuteClock } from "./useMinuteClock"
import { useSponsoredAllowance } from "./useSponsoredAllowance"

/** The account's sponsored-transaction allowance, kept apart from deposit capacity and limits. */
export function AllowanceSheet({ onClose }: { onClose: () => void }) {
  const { snapshot, refresh } = useSponsoredAllowance()
  const exhausted = snapshot.status === "ready" && snapshot.state.kind === "exhausted"
  const now = useMinuteClock(exhausted)
  const view = allowanceView(snapshot, now)

  // Uses change with every sponsored batch, so opening the sheet reads again.
  useEffect(() => {
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <Modal
      variant="create"
      label="Sponsored transactions"
      onClose={onClose}
      className="ww-feedback"
    >
      <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
        Sponsored transactions
      </GradientText>
      <section
        className="ww-allowance"
        data-testid="sponsored-allowance"
        data-state={view.state}
        aria-label={ALLOWANCE_TITLE}
      >
        <span className="ww-allowance__label">{ALLOWANCE_TITLE}</span>
        <span
          className={`ww-allowance__value${
            view.tone === "warning" ? " ww-allowance__value--warning" : ""
          }`}
          role="status"
          data-testid="sponsored-allowance-value"
        >
          {view.value}
        </span>
        <p className="ww-supportid__note" data-testid="sponsored-allowance-status">
          {view.tone === "warning" && <span aria-hidden="true">⚠ </span>}
          {view.status}
        </p>
        <p className="ww-supportid__note">{ALLOWANCE_SCOPE}</p>
        {view.retry && (
          <PrimaryGradientButton
            testId="sponsored-allowance-retry"
            title="Try again"
            onClick={refresh}
          />
        )}
      </section>
    </Modal>
  )
}
