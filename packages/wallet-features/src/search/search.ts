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
}

export type SearchAction = keyof typeof copy.actions

/**
 * A send or request typed into the search, as "send 10 to @ada" or "request 10": the dollars typed,
 * and the tag without its @, once typed.
 */
export interface Intent {
  kind: keyof typeof copy.intents
  amount: string
  tag?: string
}

export interface SearchResults<P, A> {
  intent?: Intent
  people: P[]
  activity: A[]
  actions: SearchAction[]
}

const PEOPLE_SHOWN = 5
const PEOPLE_SUGGESTED = 3
const ACTIVITY_SHOWN = 20
const DAY_MS = 24 * 60 * 60 * 1000
const AMOUNT = /^\$?(\d[\d,]*(?:\.\d+)?)$/
/** What a typed send or request takes: whole or grouped dollars with at most 2 places. */
const SEND_AMOUNT = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?$/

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
): SearchResults<P, A> {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ")
  const actions = Object.keys(copy.actions) as SearchAction[]
  if (!q) return { people: [], activity: [], actions }
  if (linkLike(q)) return { people: [], activity: [], actions: [] }
  const intent = intentOf(q)
  if (intent) {
    const named =
      intent.tag !== undefined
        ? matchPeople(people, intent.tag)
        : intent.kind === "send"
        ? people.slice(0, PEOPLE_SUGGESTED)
        : []
    return { intent, people: named, activity: [], actions: [] }
  }
  return {
    people: matchPeople(people, q),
    activity: matchActivity(activity, q, now),
    actions: actions.filter((action) => answers(action, q)),
  }
}

function intentOf(q: string): Intent | undefined {
  const [verb = "", ...rest] = q.split(" ")
  const kinds = Object.keys(copy.intents) as Intent["kind"][]
  const kind = kinds.find((k) => (copy.intents[k].verbs as readonly string[]).includes(verb))
  if (!kind) return undefined
  const joins: readonly string[] = copy.intents[kind].joins
  // A lone @ is a tag still being typed.
  const words = rest.filter((word) => word !== "@" && !joins.includes(word))
  const typed = SEND_AMOUNT.exec(words.find((word) => AMOUNT.test(word)) ?? "")
  const tag = words.find((word) => !AMOUNT.test(word))?.replace(/^@/, "")
  if (!typed || words.length !== (tag ? 2 : 1)) return undefined
  const amount = typed[1]!.replace(/,/g, "") + (typed[2] ?? "")
  if (!/[1-9]/.test(amount)) return undefined
  return tag ? { kind, amount, tag } : { kind, amount }
}

function matchPeople<P extends SearchPerson>(people: readonly P[], q: string): P[] {
  const typed = q.replace(/^@/, "")
  return people
    .filter((p) => p.name.toLowerCase().includes(typed) || p.tag.includes(typed))
    .slice(0, PEOPLE_SHOWN)
}

function answers(action: SearchAction, q: string): boolean {
  const { title, keywords } = copy.actions[action]
  return [title, ...keywords].some((phrase) =>
    [phrase, ...phrase.split(" ")].some((word) => word.toLowerCase().startsWith(q)),
  )
}

/** Each word must match the row's words, its figure or its date; a week phrase bounds the date. */
function matchActivity<A extends SearchActivity>(activity: readonly A[], q: string, now: number) {
  const weekStart = startOfWeek(now)
  const ranges: [number, number][] = []
  let rest = q
  for (const [phrase, from, to] of [
    [copy.thisWeek, weekStart, Infinity],
    [copy.lastWeek, weekStart - 7 * DAY_MS, weekStart],
  ] as const) {
    if (!rest.includes(phrase)) continue
    ranges.push([from, to])
    rest = rest.replace(phrase, " ")
  }
  const words = rest
    .split(" ")
    .filter(Boolean)
    .map((word) => word.replace(/^@/, ""))
  const month = words.some((word) => monthOf(word) !== undefined)
  return activity
    .filter((row) => {
      if (!ranges.every(([from, to]) => row.ts >= from && row.ts < to)) return false
      const text = [row.title, row.note, row.label, row.status]
        .join(" ")
        .toLowerCase()
        .replace(/@/g, "")
      return words.every(
        (word) =>
          text.includes(word) ||
          figureMatches(word, row.amount) ||
          dateMatches(word, row.ts, now, month),
      )
    })
    .slice(0, ACTIVITY_SHOWN)
}

/** "20" finds a row showing $20 or $20.xx; "20.5" finds $20.50. Compared as text, never as a float. */
function figureMatches(word: string, shown: string): boolean {
  const typed = AMOUNT.exec(word)?.[1]?.replace(/,/g, "")
  if (!typed) return false
  const figure = shown.replace(/[^\d.]/g, "")
  const [whole, cents = ""] = figure.split(".")
  const [typedWhole, typedCents] = typed.split(".")
  if (whole !== typedWhole) return false
  return typedCents === undefined || cents.padEnd(2, "0") === typedCents.padEnd(2, "0")
}

/** A day name, a month, or a day of a month typed beside one. */
function dateMatches(word: string, ts: number, now: number, month: boolean): boolean {
  const day = new Date(ts)
  if (word === copy.today) return sameDay(day, new Date(now))
  if (word === copy.yesterday) return sameDay(day, new Date(now - DAY_MS))
  const named = monthOf(word)
  if (named !== undefined) return day.getMonth() === named
  return month && /^\d{1,2}$/.test(word) && Number(word) === day.getDate()
}

function monthOf(word: string): number | undefined {
  if (word.length < 3) return undefined
  const index = copy.months.findIndex((name) => name.startsWith(word))
  return index === -1 ? undefined : index
}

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
