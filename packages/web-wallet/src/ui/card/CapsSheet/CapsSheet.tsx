import { useState } from "react"
import { useStore } from "@obsidion/front-core/react"
import { InfoBox, PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/card.copy"
import { formatCents, parseDollars } from "@obsidion/wallet-features/card/cardFormat"
import { capsView, errorWords } from "@obsidion/wallet-features/card/cardSelectors"
import { fmt } from "../../../lib/fmt"
import { Modal } from "../../parts/Modal"
import { SheetHeader } from "../../parts/SheetHeader/SheetHeader"
import { useSession } from "../../../session/session"
import { useCard } from "../CardContext"

const plain = (cents: bigint) => formatCents(cents).replace(/[$,]/g, "")

/** The per-purchase and per-day caps. A change shows as pending until it applies. */
export function CapsSheet({ onClose }: { onClose: () => void }) {
  const { controller, snapshot } = useCard()
  const state = useStore(controller.action)
  const session = useSession()
  const view = snapshot?.summary
    ? capsView(snapshot.summary, Math.floor(session.page.now() / 1000))
    : undefined
  const [perTx, setPerTx] = useState(view ? plain(view.perTx) : "")
  const [perDay, setPerDay] = useState(view ? plain(view.perDay) : "")
  const tx = parseDollars(perTx)
  const day = parseDollars(perDay)
  const mine = "name" in state && state.name === "caps"
  return (
    <Modal title={copy.caps.title} onClose={onClose}>
      <SheetHeader title={copy.caps.title} onClose={onClose} />
      <p>{copy.caps.lead}</p>
      {view?.pending && (
        <InfoBox>
          {fmt(copy.caps.pending, {
            perTx: formatCents(view.pending.perTx),
            perDay: formatCents(view.pending.perDay),
            when: view.pending.when,
          })}
        </InfoBox>
      )}
      <TextField label={copy.caps.perTx} value={perTx} onChange={setPerTx} inputMode="decimal" />
      <TextField label={copy.caps.perDay} value={perDay} onChange={setPerDay} inputMode="decimal" />
      {mine && state.status === "failed" && (
        <InfoBox tone="alert">{errorWords(state.error)}</InfoBox>
      )}
      {mine && state.status === "done" && <InfoBox tone="success">{copy.caps.done}</InfoBox>}
      <PrimaryGradientButton
        title={copy.caps.save}
        isLoading={mine && state.status === "working"}
        isDisabled={tx === undefined || day === undefined}
        onClick={() =>
          tx !== undefined &&
          day !== undefined &&
          void controller.setCaps({ perTx: tx, perDay: day })
        }
      />
    </Modal>
  )
}
