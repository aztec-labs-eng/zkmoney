import { useStore } from "@obsidion/front-core/react"
import { InfoBox, PrimaryGradientButton } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/card.copy"
import { errorWords } from "@obsidion/wallet-features/card/cardSelectors"
import { Modal } from "../../parts/Modal"
import { SheetHeader } from "../../parts/SheetHeader/SheetHeader"
import { useCard } from "../CardContext"

/** Replace the card. The new card uses the same vault. */
export function ReplaceSheet({
  cardId,
  last4,
  onClose,
}: {
  cardId: string
  last4: string
  onClose: () => void
}) {
  const { controller } = useCard()
  const state = useStore(controller.action)
  const mine = "name" in state && state.name === "replace"
  return (
    <Modal title={copy.replaceSheet.title} onClose={onClose}>
      <SheetHeader title={copy.replaceSheet.title} onClose={onClose} />
      <ul>
        {copy.replaceSheet.points.map((point) => (
          <li key={point}>{point.replace("{last4}", last4)}</li>
        ))}
      </ul>
      {mine && state.status === "failed" && (
        <InfoBox tone="alert">{errorWords(state.error)}</InfoBox>
      )}
      <PrimaryGradientButton
        title={copy.replaceSheet.confirm}
        buttonStyle="danger"
        isLoading={mine && state.status === "working"}
        onClick={() => void controller.replace(cardId).then(onClose)}
      />
      <PrimaryGradientButton
        title={copy.replaceSheet.cancel}
        buttonStyle="secondary"
        onClick={onClose}
      />
    </Modal>
  )
}
