import { useState, type ReactNode } from "react"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { useStore } from "@obsidion/front-core/react"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/card.copy"
import {
  balanceView,
  capsStatus,
  cardVault,
  centsToUnits,
  controlStatus,
  exitStage,
  heldBackRows,
  liveCard,
  pastCards,
  usdToCents,
  type TimelineRow,
} from "@obsidion/wallet-features/card/cardView"
import { withdrawRefusal } from "@obsidion/wallet-features/flows/card/cardFlows"
import { toCents } from "@obsidion/wallet-features/format"
import { Modal } from "../parts/Modal"
import { useSession } from "../../session/session"
import type { CardScreenProps } from "./CardHome"
import styles from "./card.module.css"
import { declineWords, failureWords, fundsReasonWords, money, whenLabel } from "./cardText"

type SheetProps = CardScreenProps & { onClose: () => void }

/** The user's balance in cents: what a card can be funded from. Undefined while it is unread. */
export function useWalletBalanceCents(): bigint | undefined {
  const view = useStore(useSession().balances.view)
  return view.main ? toCents(view.main.atomic, DEFAULT_DECIMALS, false) : undefined
}

/** Runs an action, closing the sheet on success and showing the words of a failure. */
function useRun(onDone: () => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  return {
    busy,
    error,
    run(action: () => Promise<unknown>) {
      setBusy(true)
      setError(undefined)
      action().then(
        () => {
          setBusy(false)
          onDone()
        },
        (e: unknown) => {
          setBusy(false)
          setError(e)
        },
      )
    },
  }
}

function Problem({ error }: { error: unknown }) {
  return error === undefined ? null : (
    <div className={styles.error} role="alert" data-testid="card-sheet-error">
      {failureWords(error)}
    </div>
  )
}

function Chips({ onPick }: { onPick: (fraction: number) => void }) {
  return (
    <div className={styles.chips}>
      {[
        ["25%", 0.25],
        ["50%", 0.5],
        ["Max", 1],
      ].map(([label, fraction]) => (
        <button
          key={label as string}
          className={styles.chip}
          onClick={() => onPick(fraction as number)}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

const dollars = (cents: bigint): string =>
  `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`

/** An amount field in USD, with the chips of a known maximum. */
export function AmountField(props: {
  label: string
  value: string
  onChange: (value: string) => void
  maxCents?: bigint
  error?: string
}) {
  return (
    <>
      <TextField
        label={props.label}
        value={props.value}
        onChange={props.onChange}
        inputMode="decimal"
        suffix="USD"
        error={props.error}
      />
      {props.maxCents !== undefined && (
        <>
          <div className={styles.sheetNote}>
            {copy.addFunds.available}: {money(props.maxCents)}
          </div>
          <Chips
            onPick={(f) =>
              props.onChange(dollars((props.maxCents! * BigInt(Math.round(f * 100))) / 100n))
            }
          />
        </>
      )}
    </>
  )
}

export function AddFundsSheet({ controller, overview, deps, onClose }: SheetProps) {
  const vault = cardVault(overview)
  const balance = useWalletBalanceCents()
  const [amount, setAmount] = useState("")
  const { busy, error, run } = useRun(onClose)
  const cents = usdToCents(amount)
  const tooMuch = cents !== undefined && balance !== undefined && cents > balance
  if (!vault) return null
  return (
    <Modal title={copy.addFunds.title} onClose={onClose}>
      <div className={styles.sheet} data-testid="card-add-sheet">
        <div className={styles.facts}>
          <div className={styles.fact}>
            <span>{copy.addFunds.from}</span>
            <span />
          </div>
          <div className={styles.fact}>
            <span>{copy.addFunds.to}</span>
            <span>{money(vault.finalBalanceCents)}</span>
          </div>
        </div>
        <AmountField
          label={copy.addFunds.amount}
          value={amount}
          onChange={setAmount}
          maxCents={balance}
          error={tooMuch ? copy.errors.generic : undefined}
        />
        <div className={styles.sheetNote}>{copy.addFunds.note}</div>
        <Problem error={error} />
        <PrimaryGradientButton
          title={cents ? `${copy.addFunds.submit} ${money(cents)}` : copy.addFunds.submit}
          isLoading={busy}
          isDisabled={!cents || cents <= 0n || tooMuch}
          onClick={() =>
            run(() => controller.topUp(vault.address, centsToUnits(cents!, deps.unitsPerCent)))
          }
          testId="card-add-submit"
        />
      </div>
    </Modal>
  )
}

export function WithdrawSheet({
  controller,
  overview,
  deps,
  onClose,
  onIndependent,
}: SheetProps & { onIndependent: () => void }) {
  const vault = cardVault(overview)
  const [amount, setAmount] = useState("")
  const { busy, error, run } = useRun(onClose)
  if (!vault) return null
  const balance = balanceView(vault)
  const cents = usdToCents(amount)
  const refusal = withdrawRefusal(error)
  const rows = refusal ? refusal.reasons : heldBackRows(vault).map((r) => r.reason)
  const heldBack = balance.vaultTotalCents - balance.withdrawableCents
  return (
    <Modal title={copy.withdrawSheet.title} onClose={onClose}>
      <div className={styles.sheet} data-testid="card-withdraw-sheet">
        <AmountField
          label={copy.addFunds.amount}
          value={amount}
          onChange={setAmount}
          maxCents={BigInt(balance.withdrawableCents)}
        />
        <div className={styles.facts}>
          <div className={styles.fact}>
            <span>{copy.withdrawSheet.available}</span>
            <span className={styles.factStrong}>{money(balance.withdrawableCents)}</span>
          </div>
          <div className={styles.fact}>
            <span>{copy.withdrawSheet.arrives}</span>
            <span className={styles.factStrong}>{copy.withdrawSheet.arrivesIn}</span>
          </div>
        </div>
        {heldBack > 0 && (
          <div className={styles.heldBack} data-testid="card-held-back">
            <div className={styles.factStrong}>
              {copy.withdrawSheet.notAvailable} · {money(heldBack)}
            </div>
            {rows.map((reason) => (
              <div key={reason} className={styles.sheetNote}>
                {fundsReasonWords(reason)}
              </div>
            ))}
          </div>
        )}
        <Problem error={error} />
        <PrimaryGradientButton
          title={cents ? `${copy.withdrawSheet.submit} ${money(cents)}` : copy.withdrawSheet.submit}
          isLoading={busy}
          isDisabled={!cents || cents <= 0n}
          onClick={() =>
            run(() =>
              controller.fastWithdraw(vault.address, centsToUnits(cents!, deps.unitsPerCent)),
            )
          }
          testId="card-withdraw-submit"
        />
        <button
          className={styles.linkButton}
          onClick={onIndependent}
          data-testid="card-withdraw-independent"
        >
          {copy.withdrawSheet.independent} · {copy.withdrawSheet.independentBlurb}
        </button>
      </div>
    </Modal>
  )
}

export function IndependentSheet({ controller, overview, deps, onClose }: SheetProps) {
  const vault = cardVault(overview)
  const [amount, setAmount] = useState("")
  const { busy, error, run } = useRun(onClose)
  if (!vault) return null
  const chain = overview.chain[vault.address.toLowerCase()]
  const stage = exitStage(chain?.exit, overview.l2Seconds)
  const cents = usdToCents(amount)
  const requestedHere = stage.kind === "waiting" || stage.kind === "due"
  return (
    <Modal title={copy.independent.title} onClose={onClose}>
      <div className={styles.sheet} data-testid="card-independent-sheet">
        {stage.kind === "waiting" && (
          <div className={styles.notice} data-testid="card-exit-waiting">
            <div className={styles.factStrong}>{copy.independent.waitingTitle}</div>
            {copy.independent.waitingBody} {whenLabel(stage.payoutAtSeconds)}.
          </div>
        )}
        {stage.kind === "due" && (
          <div className={styles.notice} data-testid="card-exit-due">
            <div className={styles.factStrong}>{copy.independent.dueTitle}</div>
            {copy.independent.dueBody}
          </div>
        )}
        {!requestedHere && (
          <>
            <div className={styles.sheetNote}>{copy.independent.body}</div>
            <AmountField
              label={copy.independent.amount}
              value={amount}
              onChange={setAmount}
              maxCents={BigInt(vault.finalBalanceCents)}
            />
          </>
        )}
        <Problem error={error} />
        {stage.kind === "due" ? (
          <PrimaryGradientButton
            title={copy.independent.collect}
            isLoading={busy}
            onClick={() => run(() => controller.completeExit(vault.address))}
            testId="card-exit-complete"
          />
        ) : stage.kind === "waiting" ? null : (
          <PrimaryGradientButton
            title={copy.independent.submit}
            isLoading={busy}
            isDisabled={!cents || cents <= 0n}
            onClick={() =>
              run(() =>
                controller.requestExit(vault.address, centsToUnits(cents!, deps.unitsPerCent)),
              )
            }
            testId="card-exit-request"
          />
        )}
      </div>
    </Modal>
  )
}

export function CapsSheet({ controller, overview, onClose }: SheetProps) {
  const vault = cardVault(overview)
  const { busy, error, run } = useRun(onClose)
  const status = vault
    ? capsStatus(vault, overview.chain[vault.address.toLowerCase()], overview.l2Seconds)
    : undefined
  const [perTxn, setPerTxn] = useState(status ? dollars(BigInt(status.perTxnCents)) : "")
  const [perDay, setPerDay] = useState(status ? dollars(BigInt(status.perDayCents)) : "")
  if (!vault || !status) return null
  const txn = usdToCents(perTxn)
  const day = usdToCents(perDay)
  const ceiling = 1_000_000n
  const invalid = txn === undefined || day === undefined || txn > ceiling || day > ceiling
  return (
    <Modal title={copy.capsSheet.title} onClose={onClose}>
      <div className={styles.sheet} data-testid="card-caps-sheet">
        <div className={styles.sheetNote}>{copy.capsSheet.body}</div>
        <TextField
          label={copy.capsSheet.perPurchase}
          value={perTxn}
          onChange={setPerTxn}
          inputMode="decimal"
          suffix="USD"
        />
        <TextField
          label={copy.capsSheet.perDay}
          value={perDay}
          onChange={setPerDay}
          inputMode="decimal"
          suffix="USD"
        />
        <div className={styles.sheetNote}>
          {copy.capsSheet.programLimit}: {money(ceiling)}
        </div>
        {status.pending && (
          <div className={styles.notice} data-testid="card-caps-pending">
            <div className={styles.factStrong}>{copy.capsSheet.pendingTitle}</div>
            {copy.card.perPurchase} {money(status.pending.perTxnCents)}, {copy.card.perDay}{" "}
            {money(status.pending.perDayCents)} · {whenLabel(status.pending.fromSeconds)}
          </div>
        )}
        {invalid && <div className={styles.sheetNote}>{copy.capsSheet.invalid}</div>}
        <Problem error={error} />
        <PrimaryGradientButton
          title={copy.capsSheet.save}
          isLoading={busy}
          isDisabled={invalid}
          onClick={() =>
            run(() => controller.setCaps(vault.address, { perTxnCents: txn!, perDayCents: day! }))
          }
          testId="card-caps-save"
        />
      </div>
    </Modal>
  )
}

export function ReplaceSheet({ controller, overview, onClose }: SheetProps) {
  const card = liveCard(overview)
  const { busy, error, run } = useRun(onClose)
  if (!card) return null
  return (
    <Modal title={copy.replaceSheet.title} onClose={onClose}>
      <div className={styles.sheet} data-testid="card-replace-sheet">
        <ul className={styles.facts}>
          {copy.replaceSheet.points.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
        <Problem error={error} />
        <PrimaryGradientButton
          title={copy.replaceSheet.confirm}
          buttonStyle="danger"
          isLoading={busy}
          onClick={() => run(() => controller.replace(card.id))}
          testId="card-replace-confirm"
        />
        <PrimaryGradientButton
          title={copy.replaceSheet.cancel}
          buttonStyle="secondary"
          onClick={onClose}
        />
      </div>
    </Modal>
  )
}

export function MoreSheet({ controller, deps, overview, onClose }: SheetProps) {
  const card = liveCard(overview)
  const past = pastCards(overview)
  const [view, setView] = useState<"menu" | "past" | "recover">("menu")
  const { busy, error, run } = useRun(() => undefined)
  const [note, setNote] = useState<ReactNode>()
  return (
    <Modal title={copy.more} onClose={onClose}>
      <div className={styles.sheet} data-testid="card-more-sheet">
        {view === "menu" && (
          <>
            {card && (
              <PrimaryGradientButton
                title={copy.card.cancel}
                buttonStyle="danger"
                isLoading={busy}
                onClick={() => run(() => controller.cancel(card.id).then(onClose))}
                testId="card-cancel"
              />
            )}
            {card && (
              <PrimaryGradientButton
                title={copy.card.reportUnauthorized}
                buttonStyle="secondary"
                onClick={() =>
                  run(async () => {
                    await deps.api.reportUnauthorized(card.id)
                    await controller.refresh()
                    setNote(copy.card.reportBlurb)
                  })
                }
                testId="card-report"
              />
            )}
            <PrimaryGradientButton
              title={copy.card.pastCards}
              buttonStyle="secondary"
              onClick={() => setView("past")}
              testId="card-past"
            />
            <PrimaryGradientButton
              title={copy.card.recover}
              buttonStyle="secondary"
              onClick={() => setView("recover")}
              testId="card-recover"
            />
            {note && <div className={styles.notice}>{note}</div>}
            <Problem error={error} />
          </>
        )}
        {view === "past" && (
          <div className={styles.group} data-testid="card-past-list">
            {past.length === 0 && <div className={styles.rowBlurb}>{copy.card.none}</div>}
            {past.map((c) => (
              <div className={styles.rowText} key={c.id}>
                <span className={styles.rowTitle}>•••• {c.last4}</span>
                <span className={styles.rowBlurb}>{c.status}</span>
              </div>
            ))}
          </div>
        )}
        {view === "recover" && (
          <>
            <div className={styles.sheetNote}>{copy.recovery.body}</div>
            <div className={styles.sheetNote} data-testid="card-recover-found">
              {copy.recovery.found}: {overview.vaults.length}
            </div>
            {overview.vaults.map((v) => {
              const note = overview.chain[v.address.toLowerCase()]?.controller
              const status = controlStatus(
                note && {
                  current: note.current.toString(),
                  pending: note.pending.toString(),
                  pendingFrom: note.pendingFrom,
                },
                deps.auth.account,
                overview.l2Seconds,
              )
              return (
                <div key={v.address} className={styles.group} data-testid="card-control">
                  <span className={styles.rowTitle}>{copy.recovery.control}</span>
                  <span className={styles.rowBlurb}>
                    {status.kind === "yours" && copy.recovery.controlYours}
                    {status.kind === "other" && copy.recovery.controlOther}
                    {status.kind === "pending" &&
                      `${
                        status.mine
                          ? copy.recovery.controlPending
                          : copy.recovery.controlPendingOther
                      } ${whenLabel(status.fromSeconds)}`}
                  </span>
                  {status.kind === "other" && (
                    <PrimaryGradientButton
                      title={copy.recovery.take}
                      isLoading={busy}
                      onClick={() => run(() => controller.takeControl(v.address))}
                      testId="card-take-control"
                    />
                  )}
                </div>
              )
            })}
            <Problem error={error} />
            <PrimaryGradientButton
              title={copy.recovery.run}
              isLoading={busy}
              onClick={() => run(() => controller.recover())}
              testId="card-recover-run"
            />
          </>
        )}
      </div>
    </Modal>
  )
}

export function TransactionSheet({ row, onClose }: { row: TimelineRow; onClose: () => void }) {
  return (
    <Modal title={row.title} onClose={onClose}>
      <div className={styles.sheet} data-testid="card-tx-sheet">
        <div className={styles.facts}>
          <div className={styles.fact}>
            <span>{copy.status[row.status] ?? copy.statusOther}</span>
            <span className={styles.factStrong}>{money(Math.abs(row.cents))}</span>
          </div>
          <div className={styles.fact}>
            <span>{whenLabel(row.atSeconds)}</span>
            <span />
          </div>
          {row.shortfallCents > 0 && (
            <div className={styles.fact}>
              <span>{copy.notPaidYet}</span>
              <span>{money(row.shortfallCents)}</span>
            </div>
          )}
        </div>
        {row.status === "declined" && (
          <div className={styles.error} data-testid="card-tx-decline">
            {declineWords(row.declineCode)}
          </div>
        )}
      </div>
    </Modal>
  )
}
