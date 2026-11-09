import { useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { exceedsBalance, POT_NAME_MAX_BYTES, useStore } from "@obsidion/front-core"
import { POT_MAX_MEMBERS } from "@obsidion/sdk"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { showReportableError } from "../../../errors/errorModal"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { decimalInput, usdAtomic } from "../../../ui/format"
import { useBusyLabel, useUserFlowActive } from "../../operations/operations"
import { PotHeader } from "../PotHeader/PotHeader"
import { createPot } from "../potFlows"
import { dayFrom, endOfDay, potDate, potPath, typedAmount } from "../potView"
import { useDecimals } from "../usePot"
import shared from "../pots.module.css"
import copy from "./NewPotScreen.copy"
import styles from "./NewPotScreen.module.css"

const SIZES = Array.from({ length: POT_MAX_MEMBERS - 1 }, (_, i) => i + 2)
const DEFAULT_DAYS = 30

/** Names a pot and its rules, then opens it with the creator's own buy-in. */
export function NewPotScreen() {
  const session = useSession()
  const navigate = useNavigate()
  const decimals = useDecimals()
  const balance = useStore(session.balances.view)
  const now = useStore(session.page.wallClock)
  const flowActive = useUserFlowActive()
  const busyLabel = useBusyLabel()
  const [name, setName] = useState("")
  const [members, setMembers] = useState(3)
  const [threshold, setThreshold] = useState(2)
  const [minimum, setMinimum] = useState("10")
  const [amount, setAmount] = useState("10")
  const [day, setDay] = useState(() => dayFrom(now, DEFAULT_DAYS))
  const [busy, setBusy] = useState(false)
  const left = useRef(false)

  const approvals = Math.min(threshold, members)
  const minAtomic = typedAmount(minimum, decimals)
  const amountAtomic = typedAmount(amount, decimals)
  const expiresAt = endOfDay(day)
  const errors = {
    name: new TextEncoder().encode(name.trim()).length > POT_NAME_MAX_BYTES ? copy.nameLong : "",
    minimum: minimum && !minAtomic ? copy.invalid : "",
    amount:
      amount && !amountAtomic
        ? copy.invalid
        : amountAtomic !== undefined && minAtomic !== undefined && amountAtomic < minAtomic
        ? copy.belowMinimum
        : exceedsBalance(balance, amountAtomic)
        ? copy.overBalance
        : "",
    day: Number(expiresAt) * 1000 <= now ? copy.pastDate : "",
  }
  const valid =
    !!name.trim() && !!minAtomic && !!amountAtomic && !Object.values(errors).some(Boolean)

  const create = async () => {
    if (!valid || !minAtomic || !amountAtomic) return
    setBusy(true)
    try {
      await createPot(
        session,
        {
          name: name.trim(),
          members,
          threshold: approvals,
          minimum: minAtomic,
          amount: amountAtomic,
          expiresAt,
        },
        (record) => {
          left.current = true
          navigate(potPath(record.address), { replace: true })
        },
      )
    } catch (e) {
      // Once its screen shows the pot, the pot's operations report how it ends.
      if (!left.current) showReportableError(e, "pot:create")
    } finally {
      if (!left.current) setBusy(false)
    }
  }

  return (
    <div className={`ww-panel ${shared.page}`}>
      <PotHeader title={copy.title} fallback="/pots" />
      <div className={`ww-panel__scroll ${shared.body}`}>
        <TextField
          label={copy.name}
          placeholder={copy.namePlaceholder}
          value={name}
          onChange={setName}
          error={errors.name || undefined}
        />
        <div className={styles.field}>
          <span className={styles.label}>{copy.members}</span>
          <div className={shared.segments} role="radiogroup" aria-label={copy.members}>
            {SIZES.map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={members === n}
                className={`zkm-btn-reset ${shared.segment}`}
                data-on={members === n || undefined}
                onClick={() => setMembers(n)}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
        <div className={styles.field}>
          <span className={styles.label}>{copy.approvals}</span>
          <div className={shared.segments} role="radiogroup" aria-label={copy.approvals}>
            {SIZES.filter((n) => n <= members).map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={approvals === n}
                className={`zkm-btn-reset ${shared.segment}`}
                data-on={approvals === n || undefined}
                onClick={() => setThreshold(n)}
              >
                {fmt(copy.ofMembers, { n, members })}
              </button>
            ))}
          </div>
        </div>
        <TextField
          label={copy.minimum}
          inputMode="decimal"
          value={minimum}
          onChange={(v) => setMinimum(decimalInput(v))}
          error={errors.minimum || undefined}
        />
        <div className={styles.field}>
          <TextField
            label={copy.amount}
            inputMode="decimal"
            value={amount}
            onChange={(v) => setAmount(decimalInput(v))}
            error={errors.amount || undefined}
          />
          {balance.main && (
            <span className={styles.available}>
              {fmt(copy.available, { amount: usdAtomic(balance.main.atomic, decimals) })}
            </span>
          )}
        </div>
        <label className={styles.field}>
          <span className={styles.label}>{copy.ends}</span>
          <input
            type="date"
            className={styles.date}
            value={day}
            min={dayFrom(now, 1)}
            onChange={(e) => setDay(e.target.value)}
          />
          {errors.day && <span className={shared.error}>{errors.day}</span>}
        </label>
        <p className={shared.hint}>
          {fmt(copy.rule, { threshold: approvals, members, date: potDate(expiresAt) })}
        </p>
        <PrimaryGradientButton
          title={busy ? copy.creating : flowActive ? busyLabel : copy.create}
          isLoading={busy}
          isDisabled={!valid || busy || flowActive}
          onClick={() => void create()}
          testId="pot-create"
        />
      </div>
    </div>
  )
}
