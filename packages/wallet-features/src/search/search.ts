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

export type SearchSetting = keyof typeof copy.settings

/**
 * What a query typed into the search spells out: a send or request, as "send 10 to @ada", "send to
 * @ada" or "request 10", with the dollars typed and the tag without its @ once typed; a paylink, as
 * "paylink 20"; or a token to deposit, as "deposit usdc", in the words typed. A send or request that
 * names someone may leave its amount to its sheet.
 */
export type Intent =
  | { kind: "send" | "request"; amount?: string; tag?: string }
  | { kind: "paylink"; amount: string }
  | { kind: "deposit"; token: string }

/** A typed send or request, which offers its payees. */
export type PayIntent = Extract<Intent, { kind: "send" | "request" }>

export interface SearchResults<P, A> {
  intent?: Intent
  people: P[]
  activity: A[]
  actions: SearchAction[]
  /** The query asks for the account's own tag, which the search copies in place. */
  copyTag?: true
  /** The settings a typed query names. The empty search offers pages only. */
  settings: SearchSetting[]
}

const PEOPLE_SHOWN = 5
const PEOPLE_SUGGESTED = 5
const ACTIVITY_SHOWN = 20
/** The pages the empty search offers. The others show once typed. */
const START: readonly SearchAction[] = [
  "send",
  "receive",
  "scan",
  "contacts",
  "activity",
  "settings",
]
/** A figure, or one still being typed, as "10.". */
const AMOUNT = /^\$?(\d[\d,]*(?:\.\d*)?)$/
/** What a typed send or request takes: whole or grouped dollars with at most 2 places. */
const SEND_AMOUNT = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2}|\.)?$/

/** Text the scan reader takes rather than the search: a link or an address. */
export const linkLike = (text: string) =>
  /^[a-z][a-z\d+.-]*:\/\/|^\S*zk\.money\S*$|^0x(?:[\da-f]{40}|[\da-f]{64})$/i.test(text.trim())

/**
 * What a typed query finds: a send or request it spells out, people, activity, pages and settings. People
 * keep the order given, so a caller passes the most recent first.
 */
export function searchResults<P extends SearchPerson, A extends SearchActivity>(
  query: string,
  { people, activity }: { people: readonly P[]; activity: readonly A[] },
  now: number,
): SearchResults<P, A> {
  const q = fold(query).trim().replace(/\s+/g, " ")
  if (!q) return { people: [], activity: [], actions: [...START], settings: [] }
  if (linkLike(q)) return { people: [], activity: [], actions: [], settings: [] }
  // A deposit or paylink typed may also name one in the activity, so its matches stay listed.
  const deposit = depositOf(q)
  // A token typed after "deposit" may name none, so Add money stays offered under its rows.
  if (deposit) {
    return {
      intent: deposit,
      people: [],
      activity: matchActivity(activity, q, now),
      actions: ["addMoney"],
      settings: [],
    }
  }
  const intent = intentOf(q)
  if (intent?.kind === "paylink") {
    return {
      intent,
      people: [],
      activity: matchActivity(activity, q, now),
      actions: [],
      settings: [],
    }
  }
  if (intent) {
    return { intent, people: peopleNamed(intent, people), activity: [], actions: [], settings: [] }
  }
  const actions = Object.keys(copy.actions) as SearchAction[]
  const settings = Object.keys(copy.settings) as SearchSetting[]
  return {
    people: matchPeople(people, q),
    activity: matchActivity(activity, q, now),
    actions: actions.filter((action) => answers(copy.actions[action], q)),
    settings: settings.filter((setting) => answers(copy.settings[setting], q)),
    ...(answers(copy.copyTag, q) && { copyTag: true as const }),
  }
}

/** The people a typed tag matches, or the first people given for a send that names nobody yet. */
function peopleNamed<P extends SearchPerson>(intent: Intent, people: readonly P[]): P[] {
  if (intent.kind !== "send" && intent.kind !== "request") return []
  if (intent.tag !== undefined) return matchPeople(people, intent.tag)
  if (intent.kind === "send") return people.slice(0, PEOPLE_SUGGESTED)
  return []
}

/** "deposit usdc": the words after the verb, less any figure, as a deposit has no amount. */
function depositOf(q: string): Intent | undefined {
  const [verb, ...rest] = q.split(" ")
  if (verb !== copy.depositVerb) return undefined
  const token = rest.filter((word) => !AMOUNT.test(word)).join(" ")
  return token ? { kind: "deposit", token } : undefined
}

type Slot = "amount" | "tag"

function intentOf(q: string): Intent | undefined {
  const [verb = "", ...rest] = q.split(" ")
  const kinds = Object.keys(copy.intents) as (keyof typeof copy.intents)[]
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
  if (kind === "paylink") {
    // A paylink goes to whoever holds its link, so it names nobody.
    if (slots.tag !== undefined || slots.amount === undefined) return undefined
    const amount = amountOf(slots.amount)
    return amount ? { kind, amount } : undefined
  }
  if (slots.amount === undefined) {
    // A send or request that names someone, or asks for a tag, leaves its amount to its sheet.
    if (slots.tag === undefined && next !== "tag" && !asksTag) return undefined
    return tag ? { kind, tag } : { kind }
  }
  const amount = amountOf(slots.amount)
  if (!amount) return undefined
  return tag ? { kind, amount, tag } : { kind, amount }
}

/** Whole or grouped dollars with at most 2 places, as typed; never zero. */
function amountOf(word: string): string | undefined {
  const typed = SEND_AMOUNT.exec(word)
  if (!typed) return undefined
  // A trailing point is cents still being typed.
  const cents = typed[2] === "." ? "" : typed[2] ?? ""
  const amount = typed[1]!.replace(/,/g, "") + cents
  return /[1-9]/.test(amount) ? amount : undefined
}

function matchPeople<P extends SearchPerson>(people: readonly P[], q: string): P[] {
  const typed = q.replace(/^@/, "")
  return people
    .filter((p) => fold(p.name).includes(typed) || p.tag.includes(typed))
    .slice(0, PEOPLE_SHOWN)
}

/** Whether a word of a page's or setting's title or keywords starts with the query. */
function answers({ title, keywords }: { title: string; keywords: readonly string[] }, q: string) {
  return [title, ...keywords].some((phrase) =>
    [phrase, ...phrase.split(" ")].some((word) => word.toLowerCase().startsWith(q)),
  )
}

/** Each word must match the row's words, its figure or its date; a week phrase bounds the date. */
function matchActivity<A extends SearchActivity>(activity: readonly A[], q: string, now: number) {
  const weekStart = startOfWeek(now)
  const lastWeekStart = new Date(weekStart)
  lastWeekStart.setDate(lastWeekStart.getDate() - 7)
  const ranges: [number, number][] = []
  let rest = q
  for (const [phrase, from, to] of [
    [copy.thisWeek, weekStart, Infinity],
    [copy.lastWeek, lastWeekStart.getTime(), weekStart],
  ] as const) {
    if (!rest.includes(phrase)) continue
    ranges.push([from, to])
    rest = rest.replace(phrase, " ")
  }
  const words = rest
    .split(" ")
    .filter(Boolean)
    .map((word) => word.replace(/^@/, ""))
  return activity
    .filter((row) => {
      if (!ranges.every(([from, to]) => row.ts >= from && row.ts < to)) return false
      const text = fold([row.title, row.note, row.label, row.status].join(" ")).replace(/@/g, "")
      return words.every(
        (word) =>
          text.includes(word) || figureMatches(word, row.amount) || dateMatches(word, row.ts, now),
      )
    })
    .slice(0, ACTIVITY_SHOWN)
}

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

/** A day name, a month, or a day of the month, with or without its ordinal ending. */
function dateMatches(word: string, ts: number, now: number): boolean {
  const day = new Date(ts)
  if (word === copy.today) return sameDay(day, new Date(now))
  if (word === copy.yesterday) {
    const yesterday = new Date(now)
    yesterday.setDate(yesterday.getDate() - 1)
    return sameDay(day, yesterday)
  }
  const named = monthOf(word)
  if (named !== undefined) return day.getMonth() === named
  const [, digits, ending] = /^(\d{1,2})([a-z]*)$/.exec(word) ?? []
  // A half-typed ending, such as "25t", still matches.
  const ordinal = copy.ordinals.some((end) => end.startsWith(ending ?? ""))
  return digits !== undefined && ordinal && Number(digits) === day.getDate()
}

function monthOf(word: string): number | undefined {
  if (word.length < 3) return undefined
  const index = copy.months.findIndex((name) => name.startsWith(word))
  return index === -1 ? undefined : index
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
