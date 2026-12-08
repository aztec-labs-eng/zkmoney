import copy from "./search.copy"

/** Someone the search can find: a contact. */
export interface SearchPerson {
  tag: string
  name: string
}

/** An activity row as the search reads it: the words and figure the row shows. */
export interface SearchActivity {
  ts: number
  title: string
  amount: string
  note?: string
  label?: string
  /** The badge the row shows, where a front words it apart from `label`. */
  status?: string
  /** The states a status word finds the row in, as `sent` and `pending` for a send on its way. */
  states?: readonly SearchStatus[]
}

/** A state typed into the search, as "failed", which keeps only the activity in it. */
export type SearchStatus = keyof typeof copy.statuses

/**
 * How a numeric date such as "12/3" reads: 12 March day first, 3 December month first. A date that
 * starts with its year, as "2026-12-03", always reads year, month, day.
 */
export type DateOrder = "day-first" | "month-first"

export interface SearchOptions {
  /** The phone's order for numeric dates. Day first when absent, as the app writes its own dates. */
  dateOrder?: DateOrder
}

export type SearchAction = keyof typeof copy.actions

/**
 * A send or request typed into the search, as "send 10 to @ada", "send to @ada" or "request 10": the
 * dollars typed, and the tag without its @, once typed. A send may leave its amount to the pay sheet.
 */
export type Intent =
  | { kind: "send"; amount?: string; tag?: string }
  | { kind: "request"; amount: string; tag?: string }

export interface SearchResults<P, A> {
  intent?: Intent
  people: P[]
  activity: A[]
  actions: SearchAction[]
}

const PEOPLE_SHOWN = 5
const PEOPLE_SUGGESTED = 5
const ACTIVITY_SHOWN = 20
/** A figure, or one still being typed, as "10.". */
const AMOUNT = /^\$?(\d[\d,]*(?:\.\d*)?)$/
/** What a typed send or request takes: whole or grouped dollars with at most 2 places. */
const SEND_AMOUNT = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2}|\.)?$/

/** Text the scan reader takes rather than the search: a link or an address. */
export const linkLike = (text: string) =>
  /^[a-z][a-z\d+.-]*:\/\/|^\S*zk\.money\S*$|^0x(?:[\da-f]{40}|[\da-f]{64})$/i.test(text.trim())

/**
 * What a typed query finds: a send or request it spells out, people, activity and pages. People
 * keep the order given, so a caller passes the most recent first.
 */
export function searchResults<P extends SearchPerson, A extends SearchActivity>(
  query: string,
  { people, activity }: { people: readonly P[]; activity: readonly A[] },
  now: number,
  { dateOrder = "day-first" }: SearchOptions = {},
): SearchResults<P, A> {
  const q = fold(query).trim().replace(/\s+/g, " ")
  const actions = Object.keys(copy.actions) as SearchAction[]
  if (!q) return { people: [], activity: [], actions }
  if (linkLike(q)) return { people: [], activity: [], actions: [] }
  const intent = intentOf(q)
  if (intent) return { intent, people: peopleNamed(intent, people), activity: [], actions: [] }
  return {
    people: matchPeople(people, q),
    activity: matchActivity(activity, q, now, dateOrder),
    actions: actions.filter((action) => answers(action, q)),
  }
}

/** The people a typed tag matches, or the first people given for a send that names nobody yet. */
function peopleNamed<P extends SearchPerson>(intent: Intent, people: readonly P[]): P[] {
  if (intent.tag !== undefined) return matchPeople(people, intent.tag)
  if (intent.kind === "send") return people.slice(0, PEOPLE_SUGGESTED)
  return []
}

type Slot = "amount" | "tag"

function intentOf(q: string): Intent | undefined {
  const [verb = "", ...rest] = q.split(" ")
  const kinds = Object.keys(copy.intents) as Intent["kind"][]
  const kind = kinds.find((k) => (copy.intents[k].verbs as readonly string[]).includes(verb))
  if (!kind) return undefined
  const joins: Readonly<Record<string, Slot>> = copy.intents[kind].joins
  const slots: Partial<Record<Slot, string>> = {}
  // A join names the next word's slot, so "to 123" is a tag and "to to" names @to. A join whose
  // slot is filled names nothing, as "for" in "request 10 for ada".
  let next: Slot | undefined
  /** Whether the words so far ask for a tag that is not typed yet, as "to" or a lone @. */
  let asksTag = false
  for (const word of rest) {
    if (next === undefined && Object.hasOwn(joins, word)) {
      const slot = joins[word]!
      if (slots[slot] === undefined) next = slot
      continue
    }
    // A lone @ is a tag still being typed.
    if (word === "@") {
      asksTag = true
      continue
    }
    const slot = next ?? (AMOUNT.test(word) ? "amount" : "tag")
    if (slots[slot] !== undefined) return undefined
    slots[slot] = word
    next = undefined
  }
  const tag = slots.tag?.replace(/^@/, "").replace(/\.zk\.money$/, "")
  if (slots.amount === undefined) {
    // A send that names someone, or asks for a tag, leaves its amount to the pay sheet.
    if (kind !== "send" || (slots.tag === undefined && next !== "tag" && !asksTag)) return undefined
    return tag ? { kind, tag } : { kind }
  }
  const typed = SEND_AMOUNT.exec(slots.amount)
  if (!typed) return undefined
  // A trailing point is cents still being typed.
  const cents = typed[2] === "." ? "" : typed[2] ?? ""
  const amount = typed[1]!.replace(/,/g, "") + cents
  if (!/[1-9]/.test(amount)) return undefined
  return tag ? { kind, amount, tag } : { kind, amount }
}

function matchPeople<P extends SearchPerson>(people: readonly P[], q: string): P[] {
  const typed = q.replace(/^@/, "")
  return people
    .filter((p) => fold(p.name).includes(typed) || p.tag.includes(typed))
    .slice(0, PEOPLE_SHOWN)
}

function answers(action: SearchAction, q: string): boolean {
  const { title, keywords } = copy.actions[action]
  return [title, ...keywords].some((phrase) =>
    [phrase, ...phrase.split(" ")].some((word) => word.toLowerCase().startsWith(q)),
  )
}

/** A test of one row, given the words it shows. */
type Test = (row: SearchActivity, text: string) => boolean

/** What a run of words means, and how many words it takes. One with no test waits for more. */
interface Read {
  length: number
  test?: Test
}

/**
 * Each word must match the row's words, its figure or its date. A phrase bounds the date ("last
 * month") or the figure ("over $100"), a run of words names a day ("3rd of December"), and a status
 * word keeps only the rows in its state.
 */
function matchActivity<A extends SearchActivity>(
  activity: readonly A[],
  q: string,
  now: number,
  order: DateOrder,
) {
  const tests = testsOf(q, now, order)
  return activity
    .filter((row) => {
      const text = fold([row.title, row.note, row.label, row.status].join(" ")).replace(/@/g, "")
      return tests.every((test) => test(row, text))
    })
    .slice(0, ACTIVITY_SHOWN)
}

function testsOf(q: string, now: number, order: DateOrder): Test[] {
  const weekStart = startOfWeek(now)
  const lastWeekStart = new Date(weekStart)
  lastWeekStart.setDate(lastWeekStart.getDate() - 7)
  const today = new Date(now)
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1).getTime()
  const lastMonthStart = new Date(today.getFullYear(), today.getMonth() - 1, 1).getTime()
  const tests: Test[] = []
  let rest = q
  for (const [phrase, from, to] of [
    [copy.thisWeek, weekStart, Infinity],
    [copy.lastWeek, lastWeekStart.getTime(), weekStart],
    [copy.thisMonth, monthStart, Infinity],
    [copy.lastMonth, lastMonthStart, monthStart],
  ] as const) {
    if (!rest.includes(phrase)) continue
    tests.push(({ ts }) => ts >= from && ts < to)
    rest = rest.replace(phrase, " ")
  }
  const words = rest.split(" ").filter(Boolean)
  for (let i = 0; i < words.length; ) {
    const read = boundAt(words, i) ?? dateAt(words, i, order) ?? wordAt(words, i, now, order)
    if (read.test) tests.push(read.test)
    i += read.length
  }
  return tests
}

/** One word, or a join that ends the query and waits for its date: "3rd of". */
function wordAt(words: readonly string[], i: number, now: number, order: DateOrder): Read {
  const word = words[i]!
  const joins: readonly string[] = [...copy.dateJoins, copy.of]
  if (i === words.length - 1 && joins.includes(word)) return { length: 1 }
  return { length: 1, test: wordTest(word, now, order) }
}

/**
 * One word: the row's words hold it, its figure or its date matches it, or it names the row's state.
 * A status word keeps only the rows in its state. Half typed, from 3 letters, it finds them too, so
 * rows only ever drop out as the word is finished. Typed with its @, it is a tag, as "@pending".
 */
function wordTest(typed: string, now: number, order: DateOrder): Test {
  const word = typed.replace(/^@/, "")
  const statuses = (Object.keys(copy.statuses) as SearchStatus[]).filter(
    (status) => word === typed && word.length >= 3 && copy.statuses[status].startsWith(word),
  )
  const whole = statuses.find((status) => copy.statuses[status] === word)
  if (whole) return ({ states }) => states?.includes(whole) ?? false
  return (row, text) =>
    text.includes(word) ||
    statuses.some((status) => row.states?.includes(status)) ||
    figureMatches(word, row.amount) ||
    dateMatches(word, row.ts, now, order)
}

/**
 * A figure's bound, as "over $100" or "less than 20.50": strictly larger or smaller, so $100 is not
 * over $100. Compared in cents. A comparator that ends the query waits for its figure.
 */
function boundAt(words: readonly string[], i: number): Read | undefined {
  for (const [sign, phrases] of [
    [1, copy.above],
    [-1, copy.below],
  ] as const) {
    for (const phrase of phrases) {
      const parts = phrase.split(" ")
      const typed = words.slice(i, i + parts.length)
      if (!typed.every((word, k) => word === parts[k])) continue
      const after = words.slice(i + typed.length)
      if (typed.length < parts.length || after.length === 0 || after.join(" ") === "$")
        return { length: words.length - i }
      const bound = centsOf(after[0]!)
      if (bound === undefined) continue
      return {
        length: parts.length + 1,
        test: ({ amount }) => {
          const shown = shownCents(amount)
          return shown !== undefined && (sign > 0 ? shown > bound : shown < bound)
        },
      }
    }
  }
  return undefined
}

/** A typed figure in cents, as "$1,250.5". */
function centsOf(typed: string): bigint | undefined {
  const [, whole, part] = SEND_AMOUNT.exec(typed) ?? []
  return whole === undefined ? undefined : toCents(whole, part?.slice(1) ?? "")
}

/** A row's figure in cents, without its sign: "-$1,250.50" is 125050. Places past cents drop. */
function shownCents(shown: string): bigint | undefined {
  const [, whole, part] = /(\d[\d,]*)(?:\.(\d+))?/.exec(shown) ?? []
  return whole === undefined ? undefined : toCents(whole, part ?? "")
}

const toCents = (whole: string, part: string) =>
  BigInt(whole.replace(/,/g, "")) * 100n + BigInt(part.padEnd(2, "0").slice(0, 2))

/** "20" finds a row showing $20 or $20.xx; "20.5" finds $20.50. Compared as text, never as a float. */
function figureMatches(word: string, shown: string): boolean {
  const typed = AMOUNT.exec(word)?.[1]?.replace(/,/g, "").replace(/\.$/, "")
  if (!typed) return false
  const figure = shown.replace(/[^\d.]/g, "")
  const [whole, cents = ""] = figure.split(".")
  const [typedWhole, typedCents] = typed.split(".")
  if (whole !== typedWhole) return false
  return typedCents === undefined || cents.padEnd(2, "0") === typedCents.padEnd(2, "0")
}

/** A day name, a numeric date, a month, or a day of the month. */
function dateMatches(word: string, ts: number, now: number, order: DateOrder): boolean {
  const day = new Date(ts)
  if (word === copy.today) return sameDay(day, new Date(now))
  if (word === copy.yesterday) {
    const yesterday = new Date(now)
    yesterday.setDate(yesterday.getDate() - 1)
    return sameDay(day, yesterday)
  }
  const date = numericDate(word, order) ?? { month: monthOf(word) }
  if (date.month !== undefined) return onDate(ts, date)
  const ofMonth = dayOf(word)
  return ofMonth !== undefined && day.getDate() === ofMonth
}

/** A day, or a month, of some year or of one: what a typed date names. */
interface DateParts {
  year?: number | undefined
  month?: number | undefined
  day?: number | undefined
}

/**
 * A date that takes more than one word, from word `i`: "Dec 3rd", "3rd of December 2026", "December
 * 2026", "in November", "on 12/3". With no year, it names that day in any year.
 */
function dateAt(words: readonly string[], i: number, order: DateOrder): Read | undefined {
  const joined = (copy.dateJoins as readonly string[]).includes(words[i]!)
  const start = joined ? i + 1 : i
  const numeric = numericDate(words[start], order)
  const date = numeric ? { ...numeric, end: start + 1 } : namedDate(words, start)
  // A lone word is read by `wordTest`, which also finds it in a row's words or figure.
  if (!date || date.end - i < 2) return undefined
  return { length: date.end - i, test: ({ ts }) => onDate(ts, date) }
}

/** A day before or after its month, and a year after both. */
function namedDate(
  words: readonly string[],
  start: number,
): (DateParts & { end: number }) | undefined {
  let at = start
  const take = <T>(read: (word: string | undefined) => T | undefined) => {
    const value = read(words[at])
    if (value !== undefined) at++
    return value
  }
  let day = take(dayOf)
  if (day !== undefined && words[at] === copy.of && monthOf(words[at + 1]) !== undefined) at++
  const month = take(monthOf)
  if (month === undefined) return day === undefined ? undefined : { day, end: at }
  day ??= take(dayOf)
  return { day, month, year: take(yearOf), end: at }
}

/**
 * "12/3", "3/12/26", "3.12.2026" or "2026-12-03". Day and month read in `order`, or the other way
 * when only that date can exist, as "25/12" month first. A two-digit year is this century's. Two
 * parts joined by a point are a figure, as "12.3".
 */
function numericDate(word: string | undefined, order: DateOrder): DateParts | undefined {
  const [, a = "", point, b = "", c] =
    /^(\d{1,4})([/.-])(\d{1,2})(?:\2(\d{1,4}))?,?$/.exec(word ?? "") ?? []
  if (point === "." && c === undefined) return undefined
  if (a.length === 4) {
    if (c !== undefined && c.length > 2) return undefined
    return real(Number(a), Number(b) - 1, c === undefined ? undefined : Number(c))
  }
  if (a.length > 2) return undefined
  if (c !== undefined && c.length !== 2 && c.length !== 4) return undefined
  const year = c === undefined ? undefined : Number(c.length === 2 ? `20${c}` : c)
  const dayFirst = real(year, Number(b) - 1, Number(a))
  const monthFirst = real(year, Number(a) - 1, Number(b))
  return order === "day-first" ? dayFirst ?? monthFirst : monthFirst ?? dayFirst
}

/** The date, if it can exist. With no year, a leap year's: 29 February can. */
function real(year: number | undefined, month: number, day?: number): DateParts | undefined {
  if (month < 0 || month > 11) return undefined
  const days = new Date(year ?? 2000, month + 1, 0).getDate()
  if (day !== undefined && (day < 1 || day > days)) return undefined
  return { year, month, day }
}

function onDate(ts: number, { year, month, day }: DateParts): boolean {
  const date = new Date(ts)
  return (
    (year === undefined || date.getFullYear() === year) &&
    (month === undefined || date.getMonth() === month) &&
    (day === undefined || date.getDate() === day)
  )
}

/** A day of the month, with or without its ordinal ending: "3", "3rd", or "3r" while typed. */
function dayOf(word: string | undefined): number | undefined {
  const [, digits, ending = ""] = /^(\d{1,2})([a-z]*),?$/.exec(word ?? "") ?? []
  const day = Number(digits)
  const ordinal = copy.ordinals.some((end) => end.startsWith(ending))
  return ordinal && day >= 1 && day <= 31 ? day : undefined
}

/** A month by its name or its first 3 letters or more: "dec", "Sept." */
function monthOf(word: string | undefined): number | undefined {
  const name = word?.replace(/[.,]$/, "") ?? ""
  if (name.length < 3) return undefined
  const index = copy.months.findIndex((month) => month.startsWith(name))
  return index === -1 ? undefined : index
}

function yearOf(word: string | undefined): number | undefined {
  const [, year] = /^(\d{4}),?$/.exec(word ?? "") ?? []
  return year === undefined ? undefined : Number(year)
}

/** Lowercase, with the curly quotes an iOS keyboard types made straight. */
const fold = (text: string) => text.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"')

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate()

/** Midnight on the Monday that starts the week holding `now`, in the device's time zone. */
function startOfWeek(now: number): number {
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  day.setDate(day.getDate() - ((day.getDay() + 6) % 7))
  return day.getTime()
}
