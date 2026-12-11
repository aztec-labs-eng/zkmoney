import { PrimaryGradientButton } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/card.copy"
import { parseUsd } from "@obsidion/wallet-features/card/cardView"
import { useState } from "react"
import { useCard } from "./CardProvider"
import { CardScreen, ErrorNote, Field, Note, useAction } from "./cardParts"

/** Adds funds to the Vault: one private token transfer from the account to the Vault address (UFR 6). */
export function FundScreen() {
  const { port, overview, reload } = useCard()
  const vault = overview.status === "ready" ? overview.overview.vault : undefined
  const [text, setText] = useState("")
  const units = parseUsd(text)
  const fund = useAction(async () => {
    if (!vault || units === undefined) throw new Error(copy.fund.invalid)
    await port.fund(vault, units)
    setText("")
  }, reload)
  return (
    <CardScreen title={copy.fund.title}>
      <p>{copy.fund.note}</p>
      <Field
        label={copy.fund.amount}
        value={text}
        onChange={setText}
        testId="card-fund-amount"
        inputMode="decimal"
        placeholder="0.00"
      />
      <ErrorNote message={fund.error} />
      {fund.done && <Note testId="card-fund-done">{copy.fund.done}</Note>}
      <PrimaryGradientButton
        title={copy.fund.submit}
        isDisabled={!vault || units === undefined}
        isLoading={fund.busy}
        onClick={() => void fund.run()}
        testId="card-fund-submit"
      />
    </CardScreen>
  )
}
