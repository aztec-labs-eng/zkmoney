import { InfoBox, PrimaryGradientButton } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import copy from "@obsidion/wallet-features/card/card.copy"
import { formatCents } from "@obsidion/wallet-features/card/cardFormat"
import { errorWords, exitView } from "@obsidion/wallet-features/card/cardSelectors"
import { fmt } from "../../../lib/fmt"
import { Modal } from "../../parts/Modal"
import { SheetHeader } from "../../parts/SheetHeader/SheetHeader"
import { useSession } from "../../../session/session"
import { AmountSheet } from "../AmountSheet/AmountSheet"
import { useCard } from "../CardContext"

/**
 * The independent withdrawal. A request starts the vault's delay, and the completion pays out after it. No
 * Labs service takes part in either step.
 */
export function ExitSheet({ onClose }: { onClose: () => void }) {
  const { controller, snapshot } = useCard()
  const state = useStore(controller.action)
  const session = useSession()
  const summary = snapshot?.summary
  if (!summary) return null
  const view = exitView(summary, Math.floor(session.page.now() / 1000))
  if (view.phase === "none") {
    return (
      <AmountSheet
        title={copy.exit.title}
        action="requestExit"
        limit={summary.balance}
        limitLine={copy.exit.lead}
        confirmLabel={() => copy.exit.request}
        doneText={copy.exit.waiting.replace("{amount}", "").trim()}
        confirm={(cents) => controller.requestExit(cents)}
        onClose={onClose}
      />
    )
  }
  const working = state.status === "working"
  return (
    <Modal title={copy.exit.title} onClose={onClose}>
      <SheetHeader title={copy.exit.title} onClose={onClose} />
      <p>
        {view.phase === "waiting"
          ? fmt(copy.exit.waiting, { amount: formatCents(view.amount), when: view.when })
          : fmt(copy.exit.waiting, { amount: formatCents(view.amount), when: "now" })}
      </p>
      {view.phase === "waiting" && <InfoBox>{copy.exit.notYet}</InfoBox>}
      {state.status === "failed" && <InfoBox tone="alert">{errorWords(state.error)}</InfoBox>}
      {state.status === "done" && <InfoBox tone="success">{copy.exit.done}</InfoBox>}
      <PrimaryGradientButton
        title={copy.exit.complete}
        isLoading={working}
        isDisabled={view.phase !== "ready"}
        onClick={() => void controller.completeExit(view.amount)}
      />
    </Modal>
  )
}
