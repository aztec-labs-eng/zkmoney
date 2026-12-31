import copy from "@obsidion/wallet-features/activity/ActivityFilters/ActivityFilters.copy"
import {
  ACTIVITY_PERIODS,
  ACTIVITY_STATUSES,
  ACTIVITY_TYPES,
  dayOf,
  NO_FILTERS,
  type ActivityAccount,
  type ActivityDate,
  type ActivityFilters,
} from "@obsidion/wallet-features/activity/activityFilters"
import { useState } from "react"
import {
  Button,
  Chip,
  DateRangeFields,
  FilterSection,
  MonthCalendar,
  monthOfDay,
  nextRange,
  Sheet,
  SheetHead,
  type CalendarMonth,
  type DateRange,
} from "@obsidion/mobile-ds"
import type { WalletAccount } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { copy as days } from "../../logic/time/time.copy"
import { longDay, monthName, shortDay } from "../../logic/time/time"
import { copy as savingsCopy } from "../SavingsScreen/SavingsScreen.copy"

/** A date filter's words: a period's name, or a custom range's days. */
export const dateWords = (date: ActivityDate): string =>
  "from" in date
    ? fill(copy.range.span, { from: shortDay(date.from, false), to: shortDay(date.to, false) })
    : copy.date[date.period]

/** Savings' vaults, named as Activity's rows name them: by the asset each holds. */
export const vaultChoices = (account: WalletAccount | undefined) =>
  (account?.savings?.lines ?? []).map(({ id, symbol, name }) => ({
    id,
    name: symbol ?? name ?? savingsCopy.unnamed,
  }))

/** `list` with `value` when it was missing, or without it. */
const toggled = <T,>(list: readonly T[], value: T): T[] =>
  list.includes(value) ? list.filter((other) => other !== value) : [...list, value]

/**
 * Activity's filters, as the web's sheet: the account, and the vault under Savings, then the type,
 * the status and the date, whose custom range is a step of its own. Nothing applies until Show
 * results.
 */
export function FiltersSheet({
  filters: applied,
  account: wallet,
  onApply,
  onClose,
}: {
  filters: ActivityFilters
  /** Whose Savings and Investments the filters offer. */
  account?: WalletAccount
  onApply(filters: ActivityFilters): void
  onClose(): void
}) {
  const [filters, setFilters] = useState(applied)
  /** Set while the custom range step shows. */
  const [range, setRange] = useState<{ picked: DateRange; month: CalendarMonth }>()
  const set = (next: Partial<ActivityFilters>) => setFilters({ ...filters, ...next })
  const { account, vault, types, statuses, date } = filters
  const vaults = vaultChoices(wallet)
  // As the web's, the section shows once there is more than the wallet, or an account is picked.
  const others: ActivityAccount[] = [
    ...(vaults.length > 0 || account === "savings" ? (["savings"] as const) : []),
    ...(wallet?.invest?.available || account === "investments" ? (["investments"] as const) : []),
  ]
  const today = dayOf(Date.now())
  const custom = date && "from" in date ? date : undefined
  const openRange = () => setRange({ picked: custom ?? {}, month: monthOfDay(custom?.to ?? today) })

  if (range) {
    const { from, to } = range.picked
    return (
      <Sheet
        onClose={onClose}
        footer={
          <Button
            title={copy.range.apply}
            isDisabled={!from}
            onPress={() => {
              if (!from) return
              set({ date: { from, to: to ?? from } })
              setRange(undefined)
            }}
          />
        }
      >
        <SheetHead title={copy.range.title} onBack={() => setRange(undefined)} />
        <DateRangeFields
          fromLabel={copy.range.from}
          toLabel={copy.range.to}
          fromText={from ? shortDay(from, true) : ""}
          toText={to ? shortDay(to, true) : ""}
          active={from && !to ? "to" : "from"}
        />
        <MonthCalendar
          month={range.month}
          onMonthChange={(month) => setRange({ ...range, month })}
          range={range.picked}
          onSelect={(day) => setRange({ ...range, picked: nextRange(range.picked, day) })}
          onSlide={(picked) => setRange({ ...range, picked })}
          max={today}
          title={monthName(range.month)}
          weekdays={days.weekdays}
          dayName={longDay}
          previousLabel={copy.range.previousMonth}
          nextLabel={copy.range.nextMonth}
        />
      </Sheet>
    )
  }

  return (
    <Sheet
      onClose={onClose}
      footer={<Button title={copy.showResults} onPress={() => onApply(filters)} />}
    >
      <SheetHead
        title={copy.title}
        action={{ label: copy.reset, onPress: () => setFilters(NO_FILTERS) }}
      />
      {others.length > 0 && (
        <FilterSection label={copy.account.label}>
          {(["wallet", ...others] as const).map((value) => (
            <Chip
              key={value}
              outline
              label={copy.account[value]}
              active={account === value}
              onPress={() =>
                set({ account: account === value ? undefined : value, vault: undefined })
              }
            />
          ))}
        </FilterSection>
      )}
      {account === "savings" && vaults.length > 0 && (
        <FilterSection label={copy.vault.label} nested>
          <Chip
            outline
            label={copy.vault.all}
            active={vault === undefined}
            onPress={() => set({ vault: undefined })}
          />
          {vaults.map(({ id, name }) => (
            <Chip
              key={id}
              outline
              label={name}
              active={vault === id}
              onPress={() => set({ vault: id })}
            />
          ))}
        </FilterSection>
      )}
      <FilterSection label={copy.type.label}>
        {ACTIVITY_TYPES.map((value) => (
          <Chip
            key={value}
            outline
            label={copy.type[value]}
            active={types.includes(value)}
            onPress={() => set({ types: toggled(types, value) })}
          />
        ))}
      </FilterSection>
      <FilterSection label={copy.status.label}>
        {ACTIVITY_STATUSES.map((value) => (
          <Chip
            key={value}
            outline
            label={copy.status[value]}
            active={statuses.includes(value)}
            onPress={() => set({ statuses: toggled(statuses, value) })}
          />
        ))}
      </FilterSection>
      <FilterSection label={copy.date.label}>
        {ACTIVITY_PERIODS.map((value) => {
          const on = !!date && "period" in date && date.period === value
          return (
            <Chip
              key={value}
              outline
              label={copy.date[value]}
              active={on}
              onPress={() => set({ date: on ? undefined : { period: value } })}
            />
          )
        })}
        <Chip
          outline
          label={custom ? dateWords(custom) : copy.date.custom}
          active={!!custom}
          icon={custom && "pencil"}
          onPress={openRange}
        />
      </FilterSection>
    </Sheet>
  )
}
