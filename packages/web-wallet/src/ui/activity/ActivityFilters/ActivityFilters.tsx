import { flushSync } from "react-dom"
import {
  DateRangeFields,
  FilterChips,
  FilterPanel,
  FilterSection,
  MonthCalendar,
  PrimaryGradientButton,
  monthOfDay,
  nextRange,
  type CalendarDay,
  type DateRange,
} from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import {
  ACTIVITY_PERIODS,
  ACTIVITY_STATUSES,
  ACTIVITY_TYPES,
  NO_FILTERS,
  type ActivityAccount,
  type ActivityDate,
  type ActivityFilters as Filters,
  type ActivityPeriod,
} from "@obsidion/wallet-features/activity/activityFilters"
import copy from "@obsidion/wallet-features/activity/ActivityFilters/ActivityFilters.copy"

/** The panel's state while it is open: the filters being chosen, and the custom range step. */
export interface FilterDraft {
  filters: Filters
  /** Set while the custom range step shows. */
  range?: { picked: DateRange; month: string }
}

const short = (day: CalendarDay, year: boolean) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(year ? { year: "numeric" } : {}),
    timeZone: "UTC",
  })

/** A date filter's chip label: a period's name, or a custom range's span. */
export function dateLabel(date: ActivityDate): string {
  return "from" in date
    ? fmt(copy.range.span, { from: short(date.from, false), to: short(date.to, false) })
    : copy.date[date.period]
}

/** The chip label of each applied filter. */
export const filterWords = {
  account: (value: ActivityAccount) => copy.account[value],
  type: (value: keyof typeof copy.type) => copy.type[value],
  status: (value: keyof typeof copy.status) => copy.status[value],
}

export interface ActivityFiltersProps {
  draft: FilterDraft
  onChange: (draft: FilterDraft) => void
  /** Savings' vaults by holding id; Vault shows under Savings when there are any. */
  vaults: readonly { id: string; name: string }[]
  /** The account has Savings to filter by. */
  savings: boolean
  /** The account has Investments to filter by. */
  investments: boolean
  today: CalendarDay
  onApply: () => void
  titleId: string
}

const ALL_VAULTS = "all"
const CUSTOM = "custom"

/** The filters panel the popover and the phone sheet both host, and its custom range step. */
export function ActivityFilters({
  draft,
  onChange,
  vaults,
  savings,
  investments,
  today,
  onApply,
  titleId,
}: ActivityFiltersProps) {
  const { filters, range } = draft
  const set = (next: Partial<Filters>) => onChange({ filters: { ...filters, ...next } })
  const step = (next: FilterDraft) => {
    flushSync(() => onChange(next))
    const panel = document.getElementById(titleId)?.closest(".zkm-filter-panel")
    const target = next.range
      ? panel?.querySelector<HTMLElement>(".zkm-filter-panel__back")
      : [...(panel?.querySelectorAll<HTMLElement>(".zkm-filter-chip") ?? [])].at(-1)
    target?.focus()
  }
  const openRange = () => {
    const picked: DateRange = filters.date && "from" in filters.date ? filters.date : {}
    step({ filters, range: { picked, month: monthOfDay(picked.to ?? today) } })
  }

  if (range) {
    const { from, to } = range.picked
    return (
      <FilterPanel
        title={copy.range.title}
        titleId={titleId}
        onBack={() => step({ filters })}
        backLabel={copy.range.back}
        footer={
          <PrimaryGradientButton
            title={copy.range.apply}
            isDisabled={!from}
            onClick={() =>
              from && step({ filters: { ...filters, date: { from, to: to ?? from } } })
            }
          />
        }
      >
        <DateRangeFields
          fromLabel={copy.range.from}
          toLabel={copy.range.to}
          fromText={from ? short(from, true) : ""}
          toText={to ? short(to, true) : ""}
          active={from && !to ? "to" : "from"}
        />
        <MonthCalendar
          month={range.month}
          onMonthChange={(month) => onChange({ filters, range: { ...range, month } })}
          range={range.picked}
          onSelect={(day) =>
            onChange({ filters, range: { ...range, picked: nextRange(range.picked, day) } })
          }
          max={today}
          today={today}
          previousMonthLabel={copy.range.previousMonth}
          nextMonthLabel={copy.range.nextMonth}
          ariaLabel={copy.range.calendar}
        />
      </FilterPanel>
    )
  }

  const date = filters.date
  const period = date && "period" in date ? date.period : date ? CUSTOM : undefined
  return (
    <FilterPanel
      title={copy.title}
      titleId={titleId}
      action={{ label: copy.reset, onClick: () => onChange({ filters: NO_FILTERS }) }}
      footer={<PrimaryGradientButton title={copy.showResults} onClick={onApply} />}
    >
      {(savings || investments) && (
        <FilterSection label={copy.account.label}>
          <FilterChips<ActivityAccount>
            variant="outline"
            allowDeselect
            options={(
              [
                "wallet",
                ...(savings ? ["savings" as const] : []),
                ...(investments ? ["investments" as const] : []),
              ] satisfies ActivityAccount[]
            ).map((value) => ({
              value,
              label: copy.account[value],
            }))}
            value={filters.account}
            onChange={(account) => set({ account, vault: undefined })}
          />
          {filters.account === "savings" && vaults.length > 0 && (
            <FilterSection label={copy.vault.label} nested>
              <FilterChips
                variant="outline"
                options={[
                  { value: ALL_VAULTS, label: copy.vault.all },
                  ...vaults.map((v) => ({ value: v.id, label: v.name })),
                ]}
                value={filters.vault ?? ALL_VAULTS}
                onChange={(vault) => set({ vault: vault === ALL_VAULTS ? undefined : vault })}
              />
            </FilterSection>
          )}
        </FilterSection>
      )}
      <FilterSection label={copy.type.label}>
        <FilterChips
          variant="outline"
          options={ACTIVITY_TYPES.map((value) => ({ value, label: copy.type[value] }))}
          values={filters.types}
          onToggle={(type) =>
            set({
              types: filters.types.includes(type)
                ? filters.types.filter((t) => t !== type)
                : [...filters.types, type],
            })
          }
        />
      </FilterSection>
      <FilterSection label={copy.status.label}>
        <FilterChips
          variant="outline"
          options={ACTIVITY_STATUSES.map((value) => ({ value, label: copy.status[value] }))}
          values={filters.statuses}
          onToggle={(status) =>
            set({
              statuses: filters.statuses.includes(status)
                ? filters.statuses.filter((s) => s !== status)
                : [...filters.statuses, status],
            })
          }
        />
      </FilterSection>
      <FilterSection label={copy.date.label}>
        <FilterChips<ActivityPeriod | typeof CUSTOM>
          variant="outline"
          allowDeselect
          options={[
            ...ACTIVITY_PERIODS.map((value) => ({ value, label: copy.date[value] })),
            date && "from" in date
              ? { value: CUSTOM, label: dateLabel(date), trailingIcon: "edit-line" }
              : { value: CUSTOM, label: copy.date.custom },
          ]}
          value={period}
          onChange={(next) => {
            if (next === CUSTOM || (next === undefined && period === CUSTOM)) return openRange()
            set({ date: next && { period: next } })
          }}
        />
      </FilterSection>
    </FilterPanel>
  )
}
