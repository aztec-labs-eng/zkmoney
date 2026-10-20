/**
 * The one new-pot form, for a pot on its own or one started in a group: what it is for, an optional
 * goal and date, and the settings rows. The roster is the caller's; it renders as `children`. The
 * name field and approval rows are shared with the invite step, so a pot is set up with one set of
 * controls.
 */
import { useEffect, useState, type ReactNode } from "react"
import { parseEscrowAmount, POT_NAME_MAX_BYTES, sanitizePotName } from "@obsidion/front-core"
import {
  ComingSoonPill,
  PrimaryGradientButton,
  RowChevron,
  SettingsRow,
  TextField,
} from "@obsidion/web-ds"
import { clampPotName, potNameBytes } from "./potDraft"
import type { PotSettings } from "./splitLink"
import { useLiveSavingsApy } from "../savings/savingsGateway"

type GoalChip = "date" | "no-date" | "no-goal"
type Row = "savings" | "missed"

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

interface SegOption {
  label: string
  selected: boolean
  disabled?: boolean
  pick: () => void
}

function Seg({ options, onPicked }: { options: SegOption[]; onPicked: () => void }) {
  return (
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
            onPicked()
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

function RowValue({ text }: { text: string }) {
  return (
    <span className="ww-pot-row__status">
      {text}
      <RowChevron />
    </span>
  )
}

/** "What it's for". Capped in bytes, as the wire measures a name. */
export function PotNameField({
  value,
  onChange,
}: {
  value: string
  onChange: (next: string) => void
}) {
  return (
    <TextField
      label="What it's for"
      placeholder="Flights"
      value={value}
      onChange={(next: string) => onChange(clampPotName(next))}
      trailing={
        potNameBytes(value) > POT_NAME_MAX_BYTES - 10 ? (
          <span className="ww-pot-hint">
            {potNameBytes(value)}/{POT_NAME_MAX_BYTES}
          </span>
        ) : undefined
      }
    />
  )
}

/** Who approves moving money: `threshold` of the roster, or the creator alone. */
export function PotApprovalRows({
  creatorOnly,
  threshold,
  memberCount,
  onChange,
}: {
  creatorOnly: boolean
  threshold: number
  memberCount: number
  onChange: (next: { creatorOnly: boolean; threshold: number }) => void
}) {
  const [open, setOpen] = useState<"decides" | "needs">()
  const k = Math.min(Math.max(1, threshold), memberCount)
  const toggle = (row: "decides" | "needs") => setOpen((o) => (o === row ? undefined : row))
  const close = () => setOpen(undefined)
  return (
    <>
      <SettingsRow
        label="Who decides"
        labelSize={14}
        onClick={() => toggle("decides")}
        trailing={<RowValue text={creatorOnly ? "Just me" : `Everyone · ${memberCount}`} />}
      />
      {open === "decides" && (
        <Seg
          onPicked={close}
          options={[
            {
              label: `Everyone · ${memberCount}`,
              selected: !creatorOnly,
              pick: () => onChange({ creatorOnly: false, threshold: k }),
            },
            {
              label: "Just me",
              selected: creatorOnly,
              pick: () => onChange({ creatorOnly: true, threshold: k }),
            },
          ]}
        />
      )}
      <SettingsRow
        label="Who can add"
        labelSize={14}
        trailing={<span className="ww-pot-row__status">Members</span>}
      />
      <SettingsRow
        label="Moving money needs"
        labelSize={14}
        onClick={() => toggle("needs")}
        trailing={<RowValue text={creatorOnly ? "Just me" : `${k} of ${memberCount}`} />}
      />
      {open === "needs" && (
        <Seg
          onPicked={close}
          options={[
            {
              label: "Just me",
              selected: creatorOnly,
              pick: () => onChange({ creatorOnly: true, threshold: k }),
            },
            ...Array.from({ length: memberCount }, (_, i) => ({
              label: `${i + 1} of ${memberCount}`,
              selected: !creatorOnly && k === i + 1,
              pick: () => onChange({ creatorOnly: false, threshold: i + 1 }),
            })),
          ]}
        />
      )}
    </>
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
  const [chip, setChip] = useState<GoalChip>("no-date")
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
    void import("./potSavingsSync")
      .then((sync) => sync.potSavingsChoice())
      .then((choice) => live && setSavingsReady(!!choice))
    return () => {
      live = false
    }
  }, [])

  const k = Math.min(Math.max(1, threshold), memberCount)
  const noGoal = chip === "no-goal"
  let goalAtomic: bigint | undefined
  let goalError: string | undefined
  if (!noGoal && goal.trim() !== "") {
    try {
      goalAtomic = parseEscrowAmount(goal, decimals).atomic
    } catch {
      goalError = "Enter a valid amount"
    }
  }
  const date = chip === "date" && day ? potDateSeconds(day) : undefined
  const pastDate = date !== undefined && date <= Date.now() / 1000
  const refundOn = refund && !noGoal && date !== undefined
  const toggle = (row: Row) => setOpen((o) => (o === row ? undefined : row))

  const value = (text: string) => <RowValue text={text} />
  const seg = (options: SegOption[]) => (
    <Seg options={options} onPicked={() => setOpen(undefined)} />
  )

  const submit = () =>
    onSubmit(sanitizePotName(name), {
      mode: creatorOnly ? "creator-only" : "multisig",
      threshold: creatorOnly ? 1 : k,
      ...(goalAtomic !== undefined && goalAtomic > 0n ? { goal: goalAtomic } : {}),
      ...(date !== undefined ? { date } : {}),
      refundIfMissed: refundOn,
      savings: !!savingsReady && savings,
    })

  return (
    <div className="ww-pay__form">
      <span className="ww-pot-hint" style={{ textAlign: "center" }}>
        {groupName ? `In ${groupName}` : "On its own, not in a group"}
      </span>
      <PotNameField value={name} onChange={setName} />
      {children}
      <div>
        <TextField
          label="Goal"
          placeholder={noGoal ? "Any amount" : "0.00"}
          inputMode="decimal"
          disabled={noGoal}
          value={noGoal ? "" : goal}
          onChange={setGoal}
          error={goalError}
        />
        <div style={{ marginTop: 8 }}>
          {seg([
            {
              label: date !== undefined ? `By ${potDateLabel(date)}` : "By a date",
              selected: chip === "date",
              pick: () => setChip("date"),
            },
            { label: "No date", selected: chip === "no-date", pick: () => setChip("no-date") },
            { label: "No goal", selected: noGoal, pick: () => setChip("no-goal") },
          ])}
        </div>
        {chip === "date" && (
          <div style={{ marginTop: 8 }}>
            <TextField
              label="Date"
              type="date"
              value={day}
              onChange={setDay}
              error={pastDate ? "Pick a day after today" : undefined}
            />
          </div>
        )}
      </div>

      <div className="ww-pay__summary">
        <PotApprovalRows
          creatorOnly={creatorOnly}
          threshold={threshold}
          memberCount={memberCount}
          onChange={(next) => {
            setCreatorOnly(next.creatorOnly)
            setThreshold(next.threshold)
          }}
        />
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
        {!noGoal && (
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
