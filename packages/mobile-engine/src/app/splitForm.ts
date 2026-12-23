// The split form the app shows (internal-docs/mobile/README.md, "Splitting a bill"): the web's
// `openSplitFlow`, whose state the `splitForm` Store projects with the figures as the web's form
// shows them.
import { WalletError } from "@obsidion/core/errors"
import { PAYMENT_REQUEST_NOTE_MAX_LEN, truncateUtf8 } from "@obsidion/sdk"
import {
  MAX_SPLIT_NAME_BYTES,
  derived,
  memoryStore,
  type ContactRow,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import { usdCents } from "@obsidion/wallet-features/money"
import { openSplitFlow, type SplitFlow } from "@obsidion/wallet-features/flows/splits/splitFlow"
import {
  atLimit,
  listFull,
  shownWays,
  splitFormView,
  type SplitScreenState,
} from "@obsidion/wallet-features/flows/splits/splitForm"
import type { CreatedSplit } from "@obsidion/wallet-features/flows/splits/splits"
import { taggedPayerName } from "@obsidion/wallet-features/splits/splitPayer"
import copy from "@obsidion/wallet-features/splits/SplitFormScreen/SplitFormScreen.copy"
import type { EngineSplitForm, SplitFormAction, SplitFormPlace } from "../protocol"
import { flowHost } from "./flowHost"

type FlowDeps = Parameters<typeof openSplitFlow>[0]

export interface SplitFormDeps {
  /** What the web's form builds its flow over, but the bill it starts from. */
  flow: Omit<FlowDeps, "from">
  ownTag: ReadonlyStore<string | undefined>
  contacts: ReadonlyStore<readonly ContactRow[]>
  /** The ids of the account's saved ways to pay. */
  saved: ReadonlyStore<readonly number[]>
}

export interface SplitForms {
  /** The `splitForm` Store. */
  view: ReadonlyStore<EngineSplitForm | undefined>
  /** Runs one of the form's commands: `add` resolves with whether it added, every other null. */
  action(params: SplitFormAction): Promise<boolean | null>
  /** The shares of split `index` whose request didn't reach their payer, when this form made it. */
  unsent(index: number): readonly number[]
  close(): void
}

/** The form as the app draws it: `state` with its figures in dollars, as the web shows them. */
function splitFormOf(
  s: SplitScreenState,
  ctx: {
    ownTag?: string
    contacts: readonly ContactRow[]
    saved: readonly number[]
    created?: number
  },
): EngineSplitForm {
  const view = splitFormView(s)
  const usd = (atomic: bigint) => usdCents({ atomic, decimals: s.decimals ?? 0 })
  const places = s.places.map(({ payer, amount }): SplitFormPlace => {
    if ("tag" in payer)
      return {
        payer,
        amount,
        title: taggedPayerName(payer.tag, ctx.contacts),
      }
    return { payer, amount, title: "name" in payer ? payer.name : copy.openPlace }
  })
  const { left } = view
  return {
    step: s.step,
    total: s.total,
    note: s.note,
    noteMax: PAYMENT_REQUEST_NOTE_MAX_LEN,
    nameMax: MAX_SPLIT_NAME_BYTES,
    places,
    custom: s.custom,
    mine: s.mine,
    myName: s.myName,
    ...(ctx.ownTag && { ownTag: ctx.ownTag }),
    ways: shownWays(s, ctx.saved),
    ...(s.refusal && { refusal: s.refusal }),
    ...(s.checking && { checking: s.checking }),
    creating: s.creating,
    ...(s.failure && { failure: s.failure }),
    full: listFull(s),
    atLimit: atLimit(s),
    figures: {
      ready: view.ready,
      ...(view.total !== undefined && { total: usd(view.total) }),
      ...(view.each !== undefined && { each: usd(view.each) }),
      ...(view.back !== undefined && { back: usd(view.back) }),
      ...(left !== undefined && { left: usd(left < 0n ? -left : left) }),
      ...(left !== undefined && left < 0n && { over: true as const }),
      ...(view.fill !== undefined && { fill: view.fill }),
    },
    ...(ctx.created !== undefined && { created: { index: ctx.created } }),
  }
}

/** `value` cut to the bytes a split's note holds, which a non-Latin script fills in fewer characters. */
const noteOf = (value: string) => truncateUtf8(value, PAYMENT_REQUEST_NOTE_MAX_LEN)

type Command = Exclude<SplitFormAction["action"], "open" | "close">

/** Each command of an open form, by its action. `add` resolves with whether it added. */
const COMMANDS: {
  [A in Command]: (
    flow: SplitFlow,
    params: Extract<SplitFormAction, { action: A }>,
  ) => void | Promise<void | boolean>
} = {
  add: (flow, { typed }) => flow.add(typed),
  total: (flow, { value }) => flow.setTotal(value),
  note: (flow, { value }) => flow.setNote(noteOf(value)),
  more: (flow) => flow.more(),
  fewer: (flow) => flow.fewer(),
  remove: (flow, { place }) => flow.remove(place),
  rename: (flow, { place, name }) => flow.rename(place, name),
  typing: (flow) => flow.typing(),
  custom: (flow) => flow.custom(),
  even: (flow) => flow.leaveCustom(),
  amount: (flow, { place, value }) => flow.setAmount(place, value),
  myName: (flow, { name }) => flow.setMyName(name),
  mine: (flow, { value }) => flow.setMine(value),
  fill: (flow, { place }) => flow.fill(place),
  next: (flow) => flow.next(),
  back: (flow) => flow.back(),
  way: (flow, { id, on }) => flow.setWay(id, on),
  create: (flow) => flow.create(),
}

/** The form the app opened last, until it closes. One form shows at a time. */
export function openSplitForms(deps: SplitFormDeps): SplitForms {
  const state = memoryStore<SplitScreenState | undefined>(undefined)
  const created = memoryStore<CreatedSplit | undefined>(undefined)
  /** The split a form made last, whose unsent shares its page opens with, closed or not. */
  let made: CreatedSplit | undefined
  const host = flowHost<SplitScreenState, SplitFlow>("split form", () => {
    state.set(undefined)
    created.set(undefined)
  })

  return {
    view: derived(
      [state, created, deps.ownTag, deps.contacts, deps.saved],
      (s, split, ownTag, contacts, saved) =>
        s &&
        splitFormOf(s, {
          ...(ownTag && { ownTag }),
          contacts,
          saved,
          ...(split && { created: split.index }),
        }),
    ),
    async action(params) {
      if (params.action === "open") {
        const { total, note } = params
        const flow: SplitFlow = openSplitFlow(
          { ...deps.flow, from: { ...(total && { total }), ...(note && { note: noteOf(note) }) } },
          () => {
            const ownTag = deps.ownTag.get()
            return {
              ...(ownTag && { ownTag }),
              saved: deps.saved.get(),
              opened: (split) => {
                made = split
                if (host.holds(flow)) created.set(split)
              },
            }
          },
        )
        host.open(flow, (next) => state.set(next))
        return null
      }
      if (params.action === "close") {
        host.end()
        return null
      }
      if (!Object.hasOwn(COMMANDS, params.action))
        throw new WalletError("invariant", "no such action on the split form")
      const run = COMMANDS[params.action] as (
        flow: SplitFlow,
        params: SplitFormAction,
      ) => void | Promise<void | boolean>
      const result = await run(host.current(), params)
      return typeof result === "boolean" ? result : null
    },
    unsent(index) {
      return made?.index === index ? made.unsent : []
    },
    close: () => host.end(),
  }
}
