import type { Page } from "@zkmoney/front-core"
import { useStore } from "@zkmoney/front-core/react"
import { Icon, Spinner } from "@zkmoney/design-system"
import { openCheckAgainFlow } from "@zkmoney/wallet-features/flows/checkAgainFlow"
import loopRightIcon from "../../../assets/deposit/loop-right-line.svg"
import { useScreenFlow } from "../useScreenFlow"
import copy from "./CheckAgainPill.copy"

/** Reads a figure again: spins while the read is out, then says it checked. */
export function CheckAgainPill({
  clock,
  checking,
  onClick,
  testId,
}: {
  /** The page's clock, which times the spin and the "Checked" note. */
  clock: Pick<Page, "now" | "seconds">
  checking: boolean
  onClick: () => void
  testId?: string
}) {
  const flow = useScreenFlow({ checking }, (latest) => openCheckAgainFlow({ clock }, latest))
  const { phase } = useStore(flow.state)
  const busy = checking || phase === "spinning"
  const checked = phase === "checked"
  return (
    <button
      type="button"
      className="zkm-btn-reset ww-deposit-sheet__check"
      disabled={busy}
      aria-busy={busy || undefined}
      onClick={() => {
        flow.press()
        onClick()
      }}
      data-testid={testId}
    >
      {checked ? copy.checked : copy.checkAgain}
      {busy ? (
        <Spinner size={11} color="var(--text-primary)" />
      ) : checked ? (
        <Icon name="check" size={11} />
      ) : (
        <img src={loopRightIcon} alt="" width={11} height={11} />
      )}
    </button>
  )
}
