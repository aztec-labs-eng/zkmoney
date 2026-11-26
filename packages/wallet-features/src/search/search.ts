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

/** A send typed into the search, as "send 10 to @ada": the tag without its @, the dollars typed. */
export interface SendIntent {
  tag: string
  amount: string
}

export interface SearchResults<P, A> {
  intent?: SendIntent
  people: P[]
  activity: A[]
  actions: SearchAction[]
}

const PEOPLE_SHOWN = 5
const ACTIVITY_SHOWN = 20
const DAY_MS = 24 * 60 * 60 * 1000
const AMOUNT = /^\$?(\d[\d,]*(?:\.\d+)?)$/
/** What a send takes: whole or grouped dollars with at most 2 places. */
const SEND_AMOUNT = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?$/

/** Text the scan reader takes rather than the search: a link or an address. */
export const linkLike = (text: string) =>
  /^[a-z][a-z\d+.-]*:\/\/|zk\.money|^0x(?:[\da-f]{40}|[\da-f]{64})$/i.test(text.trim())

/** What a typed query finds: a send it spells out, the people, the activity and the pages. */
export function searchResults<P extends SearchPerson, A extends SearchActivity>(
  query: string,
  { people, activity }: { people: readonly P[]; activity: readonly A[] },
  now: number,
): SearchResults<P, A> {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ")
  const actions = Object.keys(copy.actions) as SearchAction[]
  if (!q) return { people: [], activity: [], actions }
  if (linkLike(q)) return { people: [], activity: [], actions: [] }
  const intent = sendIntent(q)
  if (intent) return { intent, people: matchPeople(people, intent.tag), activity: [], actions: [] }
  return {
    people: matchPeople(people, q),
    activity: matchActivity(activity, q, now),
    actions: actions.filter((action) => answers(action, q)),
  }
}

function sendIntent(q: string): SendIntent | undefined {
  const [verb, ...rest] = q.split(" ")
  if (!(copy.sendVerbs as readonly string[]).includes(verb!)) return undefined
  const words = rest.filter((word) => word !== copy.sendToWord)
  const typed = SEND_AMOUNT.exec(words.find((word) => AMOUNT.test(word)) ?? "")
  const tag = words.find((word) => !AMOUNT.test(word))?.replace(/^@/, "")
  if (words.length !== 2 || !typed || !tag) return undefined
  const amount = typed[1]!.replace(/,/g, "") + (typed[2] ?? "")
  return /[1-9]/.test(amount) ? { tag, amount } : undefined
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
