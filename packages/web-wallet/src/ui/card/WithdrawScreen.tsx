import { PrimaryGradientButton } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/card.copy"
import { exitView, heldRows, parseUsd, usd } from "@obsidion/wallet-features/card/cardView"
import { useState } from "react"
import { useCard } from "./CardProvider"
import { CardScreen, ErrorNote, Field, Note, Row, useAction } from "./cardParts"

/**
 * Withdrawals (UFR 15-16, 19). The fast one needs the Co-signer, which checks that the funds are free, and the
 * screen says why funds are held. The independent one needs no service: request, wait, complete.
 */
export function WithdrawScreen() {
  const { port, overview, reload, now } = useCard()
  const loaded = overview.status === "ready" ? overview.overview : undefined
  const vault = loaded?.vault
  const balances = loaded?.balances
  const settings = loaded?.vaultState?.settings
  const [text, setText] = useState("")
  const units = parseUsd(text)

  const fast = useAction(async () => {
    if (!vault || units === undefined) throw new Error(copy.withdraw.invalid)
    await port.withdraw(vault, units)
    setText("")
  }, reload)
  const request = useAction(async () => {
    if (!vault || units === undefined) throw new Error(copy.withdraw.invalid)
    await port.requestExit(vault, units)
  }, reload)
  const exit = settings ? exitView({ amount: settings.exitAmount, at: settings.exitAt }, Math.floor(now() / 1000)) : undefined
  const complete = useAction(async () => {
    if (vault && exit?.state === "ready") await port.completeExit(vault, exit.units)
  }, reload)

  const held = balances ? heldRows(balances.held) : []
  return (
    <CardScreen title={copy.withdraw.title}>
      <ErrorNote message={loaded?.errors.balances} />
      {balances && (
        <Row
          label={copy.withdraw.available}
          value={usd(BigInt(balances.withdrawable))}
          testId="card-withdrawable"
        />
      )}
      {held.length > 0 && (
        <div data-testid="card-held">
          <h3>{copy.withdraw.heldTitle}</h3>
          {held.map((h) => (
            <Row key={h.reason} label={h.words} value={h.amount} testId={`card-held-${h.reason}`} />
          ))}
        </div>
      )}
      <Field
        label={copy.withdraw.amount}
        value={text}
        onChange={setText}
        testId="card-withdraw-amount"
        inputMode="decimal"
        placeholder="0.00"
      />
      <p>{copy.withdraw.fastNote}</p>
      <ErrorNote message={fast.error} />
      {fast.done && <Note testId="card-withdraw-sent">{copy.withdraw.sent}</Note>}
      <PrimaryGradientButton
        title={copy.withdraw.fast}
        isDisabled={!vault || units === undefined}
        isLoading={fast.busy}
        onClick={() => void fast.run()}
        testId="card-withdraw-fast"
      />
      <h3>{copy.withdraw.independentTitle}</h3>
      <p>{copy.withdraw.independentNote}</p>
      {exit?.state === "waiting" && (
        <Note testId="card-exit-waiting">
          {exit.amount}: {copy.withdraw.waiting} {exit.left}
        </Note>
      )}
      {exit?.state === "ready" && (
        <>
          <Note testId="card-exit-ready">
            {exit.amount}: {copy.withdraw.ready}
          </Note>
          <ErrorNote message={complete.error} />
          <PrimaryGradientButton
            title={copy.withdraw.complete}
            isLoading={complete.busy}
            onClick={() => void complete.run()}
            testId="card-exit-complete"
          />
        </>
      )}
      <ErrorNote message={request.error} />
      <PrimaryGradientButton
        title={copy.withdraw.request}
        buttonStyle="secondary"
        isDisabled={!vault || units === undefined}
        isLoading={request.busy}
        onClick={() => void request.run()}
        testId="card-exit-request"
      />
    </CardScreen>
  )
}
