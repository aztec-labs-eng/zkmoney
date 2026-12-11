import { PrimaryGradientButton } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/card.copy"
import { cardStatusView } from "@obsidion/wallet-features/card/cardView"
import type { CardDetails } from "@obsidion/front-core"
import { useEffect, useState } from "react"
import { useCard } from "./CardProvider"
import { CardScreen, ErrorNote, Note, Row, useAction } from "./cardParts"

/** How long the number stays on screen. */
const REVEAL_MS = 30_000

/** The card: its status, the number reveal, lock and unlock with what a lock does not stop, and replacement. */
export function CardDetailsScreen() {
  const { port, overview, reload } = useCard()
  const loaded = overview.status === "ready" ? overview.overview : undefined
  const card = loaded?.cards.find((c) => c.status !== "cancelled")
  const vault = loaded?.vault
  const [details, setDetails] = useState<CardDetails | undefined>()

  useEffect(() => {
    if (!details) return
    const timer = setTimeout(() => setDetails(undefined), REVEAL_MS)
    return () => clearTimeout(timer)
  }, [details])

  const reveal = useAction(async () => {
    if (card) setDetails(await port.revealDetails(card.cardId))
  })
  const toggle = useAction(async () => {
    if (!card) return
    await (card.status === "locked" ? port.unlock(card.cardId) : port.lock(card.cardId))
  }, reload)
  const replace = useAction(async () => {
    if (card && vault) await port.replace(vault, card)
    setDetails(undefined)
  }, reload)
  const addToVault = useAction(async () => {
    if (card && vault) await port.addCard(vault, card)
  }, reload)

  if (!card) {
    return (
      <CardScreen title={copy.details.title}>
        <Note testId="card-details-none">{copy.home.noCard}</Note>
      </CardScreen>
    )
  }
  const view = cardStatusView(card)
  return (
    <CardScreen title={copy.details.title}>
      <Row label={`${copy.details.last4} ${card.last4}`} value={view.status} testId="card-details-status" />
      {view.needsVault && (
        <>
          <Note testId="card-not-on-vault">{copy.details.notOnVault}</Note>
          <ErrorNote message={addToVault.error} />
          <PrimaryGradientButton
            title={copy.details.addToVault}
            isLoading={addToVault.busy}
            onClick={() => void addToVault.run()}
            testId="card-add-to-vault"
          />
        </>
      )}
      {details ? (
        <div data-testid="card-details-shown">
          <Row label={copy.details.number} value={details.number} testId="card-number" />
          <Row label={copy.details.cvc} value={details.cvc} testId="card-cvc" />
          <Row
            label={copy.details.expiry}
            value={`${String(details.expiryMonth).padStart(2, "0")}/${details.expiryYear}`}
          />
          <PrimaryGradientButton
            title={copy.details.hide}
            buttonStyle="secondary"
            onClick={() => setDetails(undefined)}
            testId="card-hide"
          />
        </div>
      ) : (
        <>
          <ErrorNote message={reveal.error} />
          <PrimaryGradientButton
            title={copy.details.reveal}
            isLoading={reveal.busy}
            onClick={() => void reveal.run()}
            testId="card-reveal"
          />
          <p>{copy.details.revealNote}</p>
        </>
      )}
      {view.canToggleLock && (
        <>
          <ErrorNote message={toggle.error} />
          <PrimaryGradientButton
            title={view.locked ? copy.details.unlock : copy.details.lock}
            buttonStyle="secondary"
            isLoading={toggle.busy}
            onClick={() => void toggle.run()}
            testId="card-toggle-lock"
          />
        </>
      )}
      <h3>{copy.details.lockNoteTitle}</h3>
      <ul data-testid="card-lock-note">
        {copy.details.lockNote.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p>{copy.details.replaceNote}</p>
      <ErrorNote message={replace.error} />
      <PrimaryGradientButton
        title={copy.details.replace}
        buttonStyle="secondary"
        isLoading={replace.busy}
        onClick={() => void replace.run()}
        testId="card-replace"
      />
    </CardScreen>
  )
}
