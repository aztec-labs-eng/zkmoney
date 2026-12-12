import { PrimaryGradientButton } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/card.copy"
import { capsOfPeriods, capsView, parseUsd } from "@obsidion/wallet-features/card/cardView"
import { useState } from "react"
import { useCard } from "./CardProvider"
import { CardScreen, ErrorNote, Field, Note, Row, useAction } from "./cardParts"

/**
 * The caps (UFR 13). The Vault holds them. A change applies after a delay, so the screen shows it as pending until
 * its time passes, and the old caps hold until then.
 */
export function CapsScreen() {
  const { port, overview, reload, now } = useCard()
  const loaded = overview.status === "ready" ? overview.value : undefined
  const vault = loaded?.vault
  const periods = loaded?.vaultState?.caps
  const [txn, setTxn] = useState("")
  const [day, setDay] = useState("")
  const txnUnits = parseUsd(txn)
  const dayUnits = parseUsd(day)
  const set = useAction(async () => {
    if (!vault || txnUnits === undefined || dayUnits === undefined) return
    await port.setCaps(vault, { txn: txnUnits, day: dayUnits })
    setTxn("")
    setDay("")
  }, reload)
  const seconds = Math.floor(now() / 1000)
  const caps = periods ? capsOfPeriods(periods, seconds) : undefined
  const view = caps ? capsView(caps, seconds) : undefined
  return (
    <CardScreen title={copy.caps.title}>
      <ErrorNote message={loaded?.errors.vaultState} />
      {view && (
        <>
          <Row label={copy.caps.perTxn} value={view.perTxn} testId="card-cap-txn" />
          <Row label={copy.caps.perDay} value={view.perDay} testId="card-cap-day" />
          {view.pending && (
            <Note testId="card-caps-pending">
              {copy.caps.pending} {view.pending.left}: {view.pending.perTxn} / {view.pending.perDay}
              . {copy.caps.pendingNote}
            </Note>
          )}
        </>
      )}
      <h3>{copy.caps.newCaps}</h3>
      <Field
        label={copy.caps.perTxn}
        value={txn}
        onChange={setTxn}
        testId="card-caps-txn-input"
        inputMode="decimal"
      />
      <Field
        label={copy.caps.perDay}
        value={day}
        onChange={setDay}
        testId="card-caps-day-input"
        inputMode="decimal"
      />
      <ErrorNote message={set.error} />
      {set.done && <Note testId="card-caps-sent">{copy.caps.sent}</Note>}
      <PrimaryGradientButton
        title={copy.caps.submit}
        isDisabled={!vault || txnUnits === undefined || dayUnits === undefined}
        isLoading={set.busy}
        onClick={() => void set.run()}
        testId="card-caps-submit"
      />
    </CardScreen>
  )
}
