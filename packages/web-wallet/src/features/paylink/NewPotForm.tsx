/**
 * The one new-pot form, for a pot on its own or one started in a group: what it is for, an optional
 * goal and date, and the settings rows. The roster is the caller's, opened from "Who can add".
 */
import { useEffect, useState, type ReactNode } from "react"
import { money, parseEscrowAmount, POT_NAME_MAX_BYTES, sanitizePotName } from "@obsidion/front-core"
import { ComingSoonPill, PrimaryGradientButton, RowChevron, TextField } from "@obsidion/web-ds"
import { decimalInput } from "../../ui/format"
import { clampPotName, potNameBytes } from "./potDraft"
import type { PotSettings } from "./splitLink"
import { useLiveSavingsApy } from "../savings/savingsGateway"

type Row = "who" | "needs" | "savings" | "anyone" | "missed"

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

/** What the form holds so far, for a preview of the pot. */
export interface PotFormDraft {
  name?: string
  goal?: bigint
  date?: number
  /** "4.5% a year" while savings are on and the rate is known. */
  savingsRate?: string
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
  /** Hides the line saying where the pot lives. */
  hideContext?: boolean
  /** The "Who can add" value. */
  who: string
  /** The roster picker, opened from the "Who can add" row. */
  roster?: ReactNode
  /** Notes under the settings. */
  children?: ReactNode
  onDraft?: (draft: PotFormDraft) => void
  onSubmit: (name: string | undefined, settings: PotSettings) => void
}

/** One settings line: a muted label, the value, and a chevron when it opens. */
function SettingLine({
  label,
  value,
  onClick,
}: {
  label: string
  value: ReactNode
  onClick?: () => void
}) {
  const content = (
    <>
      <span className="zkm-settings-row__label ww-pot-muted" style={{ fontSize: 14 }}>
        {label}
      </span>
      <span className="zkm-row-spacer" />
      <span className="ww-pot-row__status">
        {value}
        {onClick && <RowChevron />}
      </span>
    </>
  )
  return onClick ? (
    <button type="button" className="zkm-btn-reset zkm-settings-row" onClick={onClick}>
      {content}
    </button>
  ) : (
    <div className="zkm-settings-row">{content}</div>
  )
}

export function NewPotForm({
  groupName,
  memberCount,
  decimals,
  busy,
  disabled,
  submitLabel,
  hideContext,
  who,
  roster,
  children,
  onDraft,
  onSubmit,
}: NewPotFormProps) {
  const [name, setName] = useState("")
  const [goal, setGoal] = useState("")
  const [day, setDay] = useState("")
  const [creatorOnly, setCreatorOnly] = useState(false)
  const [threshold, setThreshold] = useState(2)
  const [savings, setSavings] = useState(true)
  const [refund, setRefund] = useState(false)
  const [anyone, setAnyone] = useState(false)
  const [open, setOpen] = useState<Row>()
  const [savingsReady, setSavingsReady] = useState<boolean>()
  const apy = useLiveSavingsApy()
  useEffect(() => {
    let live = true
    void import("./potSavingsSync")
      .then((sync) => sync.potSavingsChoice())
      .then(
        (choice) => live && setSavingsReady(!!choice),
        () => live && setSavingsReady(false),
      )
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
  const rate = savingsRate(apy.settled ? apy.apy : undefined)
  const toggle = (row: Row) => setOpen((o) => (o === row ? undefined : row))

  const savingsShown = savingsReady !== false && savings
  useEffect(() => {
    onDraft?.({
      ...(sanitizePotName(name) ? { name: sanitizePotName(name) } : {}),
      ...(hasGoal ? { goal: goalAtomic } : {}),
      ...(date !== undefined ? { date } : {}),
      ...(savingsShown && rate ? { savingsRate: rate } : {}),
    })
  }, [name, hasGoal, goalAtomic, date, savingsShown, rate]) // eslint-disable-line react-hooks/exhaustive-deps

  const value = (text: string) => <b>{text}</b>
  const seg = (
    options: { label: string; selected: boolean; disabled?: boolean; pick: () => void }[],
  ) => (
    <div className="ww-seg ww-seg--wrap" role="group">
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
      anyoneCanAdd: !!savingsReady && savings && anyone,
    })

  return (
    <div className="ww-pay__form ww-group-form" style={{ gap: 16, flex: 1 }}>
      {!hideContext && (
        <span className="ww-pot-hint" style={{ textAlign: "center", fontSize: 13, marginTop: -8 }}>
          {groupName ? `In ${groupName}` : "On its own, not in a group"}
        </span>
      )}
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
      <div className="ww-pot-hero" style={{ padding: "4px 0" }}>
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

      <div className="ww-pay__summary ww-pot-settings">
        <SettingLine
          label="Who can add"
          value={value(who)}
          {...(roster ? { onClick: () => toggle("who") } : {})}
        />
        {open === "who" && roster && <div style={{ padding: "12px 0" }}>{roster}</div>}
        <SettingLine
          label="Moving money needs"
          value={value(creatorOnly ? "Just me" : `${k} of ${memberCount}`)}
          onClick={() => toggle("needs")}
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
          <SettingLine label="Savings" value={<ComingSoonPill />} />
        ) : (
          <>
            <SettingLine
              label="Savings"
              value={value(savings ? ["On", rate].filter(Boolean).join(" · ") : "Off")}
              onClick={() => toggle("savings")}
            />
            {open === "savings" &&
              seg([
                { label: "On", selected: savings, pick: () => setSavings(true) },
                { label: "Off", selected: !savings, pick: () => setSavings(false) },
              ])}
            {savings && (
              <>
                <SettingLine
                  label="Anyone with the link"
                  value={value(anyone ? "Can add" : "Can't add")}
                  onClick={() => toggle("anyone")}
                />
                {open === "anyone" &&
                  seg([
                    { label: "Can add", selected: anyone, pick: () => setAnyone(true) },
                    { label: "Can't add", selected: !anyone, pick: () => setAnyone(false) },
                  ])}
                {anyone && (
                  <span className="ww-pot-hint" style={{ padding: "12px 0" }}>
                    What they add counts toward your share. Anyone with the link sees the total.
                  </span>
                )}
              </>
            )}
          </>
        )}
        {hasGoal && (
          <>
            <SettingLine
              label="If the goal is missed"
              value={value(refundOn ? "Refund everyone" : "Decide then")}
              onClick={() => toggle("missed")}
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
              <span className="ww-pot-hint" style={{ paddingBottom: 12 }}>
                Pick a date to refund everyone when it passes.
              </span>
            )}
            {refundOn && (
              <span className="ww-pot-hint" style={{ padding: "12px 0" }}>
                Money sent to a deposit address comes back through an approved refund.
              </span>
            )}
          </>
        )}
      </div>
      {children}

      <div className="ww-pot-foot">
        <PrimaryGradientButton
          title={submitLabel ?? (groupName ? "Start the pot" : "Create pot")}
          // Until the savings check settles, a tap would make a DAI pot that was meant to save.
          isDisabled={!!busy || !!disabled || !!goalError || pastDate || savingsReady === undefined}
          onClick={submit}
        />
      </div>
    </div>
  )
}
