/**
 * The one new-pot form, for a pot on its own or one started in a group: what it is for, an optional
 * goal and date, and the settings rows. The roster is the caller's; it renders as `children`.
 */
import { useEffect, useState, type ReactNode } from "react"
import { money, parseEscrowAmount, POT_NAME_MAX_BYTES, sanitizePotName } from "@obsidion/front-core"
import {
  ComingSoonPill,
  PrimaryGradientButton,
  RowChevron,
  SettingsRow,
  TextField,
} from "@obsidion/web-ds"
import { decimalInput } from "../../ui/format"
import { clampPotName, potNameBytes } from "./potDraft"
import { potSavingsToken, type PotSettings } from "./splitLink"
import { useLiveSavingsApy } from "../savings/savingsGateway"

type Row = "needs" | "savings" | "missed"

/** End of the picked day, local time, in unix seconds. */
export function potDateSeconds(day: string): number | undefined {
  const ms = new Date(`${day}T23:59:59`).getTime()
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined
}

export function potDateLabel(seconds: number): string {
  return new Date(seconds * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" })
}

/** "4.5% a year", or undefined while the rate is unknown. */
export function savingsRate(apy: number | undefined): string | undefined {
  return apy === undefined ? undefined : `${(apy * 100).toFixed(1)}% a year`
}

/** Typed amount text as base units, or undefined while it is empty or not a number. */
export function parseAtomic(text: string, decimals: number): bigint | undefined {
  if (text.trim() === "") return undefined
  try {
    return parseEscrowAmount(text, decimals).atomic
  } catch {
    return undefined
  }
}

/** A headline amount the user types: plain while focused, formatted once they leave it. */
export function HeroAmountInput({
  label,
  value,
  decimals,
  placeholder = "$0",
  onChange,
}: {
  label: string
  value: string
  decimals: number
  placeholder?: string
  onChange: (next: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const atomic = parseAtomic(value, decimals)
  return (
    <input
      className="ww-pot-hero__amount ww-pot-hero__input"
      aria-label={label}
      placeholder={placeholder}
      inputMode="decimal"
      value={editing || atomic === undefined ? value && `$${value}` : money(atomic, decimals)}
      onFocus={() => setEditing(true)}
      onBlur={() => setEditing(false)}
      onChange={(e) => onChange(decimalInput(e.target.value.replace(/[$,\s]/g, "")))}
    />
  )
}

export interface NewPotFormProps {
  /** Set for a pot started in a group. */
  groupName?: string
  /** Roster size, creator included. */
  memberCount: number
  decimals: number
  busy?: boolean
  /** Holds the button back, e.g. while the wallet connects. */
  disabled?: boolean
  submitLabel?: string
  /** The roster, between the name and the goal. */
  children?: ReactNode
  onSubmit: (name: string | undefined, settings: PotSettings) => void
}

export function NewPotForm({
  groupName,
  memberCount,
  decimals,
  busy,
  disabled,
  submitLabel,
  children,
  onSubmit,
}: NewPotFormProps) {
  const [name, setName] = useState("")
  const [goal, setGoal] = useState("")
  const [day, setDay] = useState("")
  const [creatorOnly, setCreatorOnly] = useState(false)
  const [threshold, setThreshold] = useState(2)
  const [savings, setSavings] = useState(true)
  const [refund, setRefund] = useState(false)
  const [open, setOpen] = useState<Row>()
  const [savingsReady, setSavingsReady] = useState<boolean>()
  const apy = useLiveSavingsApy()
  useEffect(() => {
    let live = true
    void potSavingsToken().then((token) => live && setSavingsReady(!!token))
    return () => {
      live = false
    }
  }, [])

  const k = Math.min(Math.max(1, threshold), memberCount)
  let goalAtomic: bigint | undefined
  let goalError: string | undefined
  if (goal.trim() !== "") {
    try {
      goalAtomic = parseEscrowAmount(goal, decimals).atomic
    } catch {
      goalError = "Enter a valid amount"
    }
  }
  const hasGoal = goalAtomic !== undefined && goalAtomic > 0n
  const date = day ? potDateSeconds(day) : undefined
  const pastDate = date !== undefined && date <= Date.now() / 1000
  const refundOn = refund && hasGoal && date !== undefined
  const toggle = (row: Row) => setOpen((o) => (o === row ? undefined : row))

  const value = (text: string) => (
    <span className="ww-pot-row__status">
      <b>{text}</b>
      <RowChevron />
    </span>
  )
  const seg = (
    options: { label: string; selected: boolean; disabled?: boolean; pick: () => void }[],
  ) => (
    <div className="ww-seg ww-seg--wrap" role="group" style={{ marginBottom: 12 }}>
      {options.map((o) => (
        <button
          key={o.label}
          type="button"
          className="zkm-btn-reset ww-seg__option"
          data-selected={o.selected || undefined}
          aria-pressed={o.selected}
          disabled={o.disabled}
          onClick={() => {
            o.pick()
            setOpen(undefined)
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  )

  const submit = () =>
    onSubmit(sanitizePotName(name), {
      mode: creatorOnly ? "creator-only" : "multisig",
      threshold: creatorOnly ? 1 : k,
      ...(hasGoal ? { goal: goalAtomic } : {}),
      ...(date !== undefined ? { date } : {}),
      refundIfMissed: refundOn,
      savings: !!savingsReady && savings,
    })

  return (
    <div className="ww-pay__form">
      <span className="ww-pot-hint" style={{ textAlign: "center" }}>
        {groupName ? `In ${groupName}` : "On its own, not in a group"}
      </span>
      <TextField
        label="What it's for"
        placeholder="Flights"
        value={name}
        onChange={(next: string) => setName(clampPotName(next))}
        trailing={
          potNameBytes(name) > POT_NAME_MAX_BYTES - 10 ? (
            <span className="ww-pot-hint">
              {potNameBytes(name)}/{POT_NAME_MAX_BYTES}
            </span>
          ) : undefined
        }
      />
      {children}
      <div className="ww-pot-hero" style={{ padding: "8px 0" }}>
        <span className="ww-pot-hero__label">Goal</span>
        <HeroAmountInput
          label="Goal"
          placeholder="No goal"
          value={goal}
          decimals={decimals}
          onChange={setGoal}
        />
        {goalError && (
          <span className="ww-pot-hint" data-tone="pink">
            {goalError}
          </span>
        )}
        <div className="zkm-amount-chips ww-pot-chips">
          <label className="zkm-amount-chip zkm-amount-chip--flat" data-on={!!date || undefined}>
            {date !== undefined ? `By ${potDateLabel(date)}` : "Add a date"}
            <input
              type="date"
              aria-label="Date"
              value={day}
              onClick={(e) => {
                try {
                  e.currentTarget.showPicker?.()
                } catch {
                  // the picker opens on its own where showPicker is refused
                }
              }}
              onChange={(e) => setDay(e.target.value)}
            />
          </label>
        </div>
        {pastDate && (
          <span className="ww-pot-hint" data-tone="pink">
            Pick a day after today
          </span>
        )}
      </div>

      <div className="ww-pay__summary" style={{ gap: 0, padding: "0 14px" }}>
        <SettingsRow
          label="Who can add"
          labelSize={14}
          trailing={
            <span className="ww-pot-row__status">
              <b>Members</b>
            </span>
          }
        />
        <SettingsRow
          label="Moving money needs"
          labelSize={14}
          onClick={() => toggle("needs")}
          trailing={value(creatorOnly ? "Just me" : `${k} of ${memberCount}`)}
        />
        {open === "needs" &&
          seg([
            { label: "Just me", selected: creatorOnly, pick: () => setCreatorOnly(true) },
            ...Array.from({ length: memberCount }, (_, i) => ({
              label: `${i + 1} of ${memberCount}`,
              selected: !creatorOnly && k === i + 1,
              pick: () => {
                setCreatorOnly(false)
                setThreshold(i + 1)
              },
            })),
          ])}
        {savingsReady === false ? (
          <SettingsRow label="Savings" labelSize={14} disabled trailing={<ComingSoonPill />} />
        ) : (
          <>
            <SettingsRow
              label="Savings"
              labelSize={14}
              onClick={() => toggle("savings")}
              trailing={value(
                savings
                  ? ["On", savingsRate(apy.settled ? apy.apy : undefined)]
                      .filter(Boolean)
                      .join(" · ")
                  : "Off",
              )}
            />
            {open === "savings" &&
              seg([
                { label: "On", selected: savings, pick: () => setSavings(true) },
                { label: "Off", selected: !savings, pick: () => setSavings(false) },
              ])}
          </>
        )}
        {hasGoal && (
          <>
            <SettingsRow
              label="If the goal is missed"
              labelSize={14}
              onClick={() => toggle("missed")}
              trailing={value(refundOn ? "Refund everyone" : "Decide then")}
            />
            {open === "missed" &&
              seg([
                { label: "Decide then", selected: !refundOn, pick: () => setRefund(false) },
                {
                  label: "Refund everyone",
                  selected: refundOn,
                  disabled: date === undefined,
                  pick: () => setRefund(true),
                },
              ])}
            {open === "missed" && date === undefined && (
              <span className="ww-pot-hint">Pick a date to refund everyone when it passes.</span>
            )}
            {refundOn && (
              <span className="ww-pot-hint">
                Money sent to a deposit address comes back through an approved refund.
              </span>
            )}
          </>
        )}
      </div>

      <PrimaryGradientButton
        title={submitLabel ?? (groupName ? "Start the pot" : "Create pot")}
        isDisabled={!!busy || !!disabled || !!goalError || pastDate}
        onClick={submit}
      />
    </div>
  )
}
