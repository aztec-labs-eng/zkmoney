import { useState, type ReactNode } from "react"
import { useStore } from "@obsidion/front-core/react"
import { ChipButton, InfoBox, PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { formatCents, parseDollars } from "@obsidion/wallet-features/card/cardFormat"
import { errorWords } from "@obsidion/wallet-features/card/cardSelectors"
import type { CardActionName } from "@obsidion/wallet-features/card/cardAction"
import { fmt } from "../../../lib/fmt"
import { Modal } from "../../parts/Modal"
import { SheetHeader } from "../../parts/SheetHeader/SheetHeader"
import { useCard } from "../CardContext"
import copy from "./AmountSheet.copy"

/**
 * A sheet with one dollar amount, chips against `limit` (cents) and a confirm that runs `confirm` with the
 * amount in cents. It shows the controller's action state for `action`.
 */
export function AmountSheet({
  title,
  action,
  limit,
  limitLine,
  confirmLabel,
  doneText,
  confirm,
  onClose,
  children,
}: {
  title: string
  action: CardActionName
  limit: bigint
  limitLine: string
  confirmLabel: (amount: string) => string
  doneText: string
  confirm: (cents: bigint) => unknown
  onClose: () => void
  children?: ReactNode
}) {
  const { controller } = useCard()
  const state = useStore(controller.action)
  const [text, setText] = useState("")
  const cents = parseDollars(text)
  const over = cents !== undefined && cents > limit
  const mine = "name" in state && state.name === action
  const working = mine && state.status === "working"
  const done = mine && state.status === "done"
  const chip = (label: string, part: bigint) => (
    <ChipButton
      label={label}
      disabled={working}
      onClick={() => setText(formatCents((limit * part) / 100n).replace(/[$,]/g, ""))}
    />
  )
  return (
    <Modal title={title} onClose={onClose}>
      <SheetHeader title={title} onClose={onClose} />
      <TextField
        label={copy.amount}
        value={text}
        onChange={setText}
        inputMode="decimal"
        suffix={copy.usd}
        error={over ? fmt(copy.tooMuch, { limit: formatCents(limit) }) : undefined}
      />
      <p>{limitLine}</p>
      <div>
        {chip(copy.chips.quarter, 25n)}
        {chip(copy.chips.half, 50n)}
        {chip(copy.chips.max, 100n)}
      </div>
      {children}
      {mine && state.status === "failed" && (
        <InfoBox tone="alert">{errorWords(state.error)}</InfoBox>
      )}
      {done && <InfoBox tone="success">{doneText}</InfoBox>}
      <PrimaryGradientButton
        title={confirmLabel(cents === undefined ? "" : formatCents(cents))}
        isLoading={working}
        isDisabled={cents === undefined || cents === 0n || over || done}
        onClick={() => cents !== undefined && void confirm(cents)}
      />
    </Modal>
  )
}
