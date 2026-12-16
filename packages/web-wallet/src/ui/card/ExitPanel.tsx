import { useState } from "react"
import { InfoBox, PrimaryGradientButton, Spinner } from "@obsidion/web-ds"
import {
  centsToUnits,
  exitPayoutAt,
  formatCents,
  parseDollars,
  utcDateTime,
  type CardClient,
  type UserVault,
} from "@obsidion/card"
import { fmt } from "../../lib/fmt"
import copy from "./CardScreen.copy"
import styles from "./CardScreen.module.css"
import { cardErrorText } from "./errorText"
import { onSuccess, useAction } from "./useAction"
import { useOpened } from "../parts/useScreenFlow"

type Status = Awaited<ReturnType<CardClient["vaults"]["exitStatus"]>>

const dollars = (units: bigint, perCent: bigint) => `$${formatCents(units / perCent)}`
const smaller = (a: bigint, b: bigint) => (a < b ? a : b)

/**
 * Independent withdrawal. It reads the Vault from the chain and derives its keys on the device, so it works with
 * every Card System service down (design 6.6). `vault` is given when the card home found it, else this panel finds
 * the account's first Vault on the chain.
 */
export function ExitPanel({
  client,
  vault: given,
  onDone,
}: {
  client: CardClient
  vault?: UserVault
  onDone?: () => unknown
}) {
  const [vault, setVault] = useState<UserVault | undefined>(given)
  const [status, setStatus] = useState<Status | undefined>(undefined)
  const [searched, setSearched] = useState(false)
  const load = useAction()
  const act = useAction()
  const [amount, setAmount] = useState("")
  const perCent = client.unitsPerCent

  const refresh = async (known?: UserVault) => {
    const result = await load.run(async () => {
      const v = known ?? vault ?? (await client.findVaults())[0]?.vault
      if (v) setVault(v)
      return v ? await client.vaults.exitStatus(v) : undefined
    })
    setSearched(true)
    if (result?.value) setStatus(result.value)
  }
  useOpened(() => void refresh(given))

  if (!searched && !status) return <Spinner />
  if (!vault) {
    return (
      <div className={styles.stack}>
        <h3>{copy.withdraw.independent}</h3>
        {load.error !== undefined ? (
          <InfoBox tone="alert">{cardErrorText(load.error)}</InfoBox>
        ) : (
          <InfoBox>{copy.withdraw.noVault}</InfoBox>
        )}
      </div>
    )
  }
  if (!status) return <InfoBox tone="alert">{cardErrorText(load.error)}</InfoBox>

  const note = status.exits[0]
  const cents = amount === "" ? undefined : parseDollars(amount)
  const wanted = cents === undefined ? undefined : centsToUnits(cents, perCent)
  const bad = amount !== "" && cents === undefined
  const done = async () => {
    setAmount("")
    await refresh(vault)
    await onDone?.()
  }
  const amountField = (
    <label className={styles.field}>
      {copy.withdraw.exitAmount}
      <input
        className={styles.input}
        inputMode="decimal"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
      />
    </label>
  )

  let body
  if (note) {
    const payoutAt = exitPayoutAt(note.recordedAt)
    const cap = smaller(note.amountUnits, status.balanceUnits)
    const pay = wanted === undefined ? cap : smaller(wanted, cap)
    body =
      status.now >= payoutAt ? (
        <>
          <InfoBox>{fmt(copy.withdraw.exitReady, { amount: dollars(cap, perCent) })}</InfoBox>
          {amountField}
          <span className={styles.muted}>{copy.withdraw.exitRest}</span>
          {status.balanceUnits < note.amountUnits && (
            <>
              <span className={styles.muted}>{copy.withdraw.closeExitNote}</span>
              <PrimaryGradientButton
                title={copy.withdraw.closeExit}
                buttonStyle="secondary"
                isLoading={act.busy}
                onClick={() => void act.run(() => client.closeExit(vault)).then(onSuccess(done))}
              />
            </>
          )}
          <PrimaryGradientButton
            title={
              wanted === undefined
                ? copy.withdraw.finishAll
                : fmt(copy.withdraw.finishExit, { amount: dollars(pay, perCent) })
            }
            isDisabled={pay <= 0n || bad}
            isLoading={act.busy}
            onClick={() => void act.run(() => client.finishExit(vault, pay)).then(onSuccess(done))}
          />
        </>
      ) : (
        <InfoBox>{fmt(copy.withdraw.exitWaiting, { time: utcDateTime(payoutAt) })}</InfoBox>
      )
  } else if (status.progress.kind === "open") {
    body = <InfoBox>{copy.withdraw.exitBusy}</InfoBox>
  } else {
    const request =
      wanted === undefined ? status.balanceUnits : smaller(wanted, status.balanceUnits)
    body = (
      <>
        {amountField}
        <PrimaryGradientButton
          title={wanted === undefined ? copy.withdraw.requestAll : copy.withdraw.requestExit}
          buttonStyle="secondary"
          isDisabled={request <= 0n || bad}
          isLoading={act.busy}
          onClick={() =>
            void act.run(() => client.requestExit(vault, request)).then(onSuccess(done))
          }
        />
      </>
    )
  }

  return (
    <div className={styles.stack} data-testid="card-exit">
      <h3>{copy.withdraw.independent}</h3>
      <span className={styles.muted}>{copy.withdraw.independentNote}</span>
      {load.error !== undefined && <InfoBox tone="alert">{copy.withdraw.exitStale}</InfoBox>}
      <span>
        {fmt(copy.withdraw.vaultBalance, { amount: dollars(status.balanceUnits, perCent) })}
      </span>
      {body}
      {act.error !== undefined && <InfoBox tone="alert">{cardErrorText(act.error)}</InfoBox>}
    </div>
  )
}
