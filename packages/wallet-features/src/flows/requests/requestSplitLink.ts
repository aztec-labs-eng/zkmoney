/**
 * A request link handed out from New request: a split with one open share, for the typed amount or
 * any amount. Its link is known before the split is saved, so a copy or a share hands it out at
 * once, and the split is created behind it. The form handed out again reuses its split; a changed
 * form makes a new one, and the one before stays in Requests.
 */
import { WalletError } from "@obsidion/core/errors"
import {
  bestEffort,
  memoryStore,
  parseEscrowAmount,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import { createSplit, nextSplitLink, type SplitSession } from "../splits/splits"

/** The form a request link asks for: an amount ("" for any amount) and a note. */
export interface RequestLinkForm {
  amountInput: string
  note: string
}

export interface RequestSplitLinkState {
  /** The next split's index and link, read ahead of a hand-out. */
  next?: { index: number; url: string }
  /** The split the form `key` was handed out as. */
  made?: { key: string; url: string }
  /** The last hand-out's split wasn't created: its link never opens. */
  failed: boolean
}

export interface RequestSplitLink {
  state: ReadonlyStore<RequestSplitLinkState>
  /** The link a hand-out of `form` gives: its split's, or the next split's. */
  url(form: RequestLinkForm): string | undefined
  /** Hands `form` out: creates its split under the link `url` gave, unless it was handed out. */
  handOut(form: RequestLinkForm): void
  start(signal: AbortSignal): void
}

const formKey = ({ amountInput, note }: RequestLinkForm) =>
  JSON.stringify([amountInput.trim(), note.trim()])

export function openRequestSplitLink(session: SplitSession): RequestSplitLink {
  const state = memoryStore<RequestSplitLinkState>({ failed: false })
  const set = (next: Partial<RequestSplitLinkState>) => state.set({ ...state.get(), ...next })
  let shown: AbortSignal | undefined
  let reading = false
  /** Reads the next split's link, unless one is read or reading. */
  const readNext = () => {
    if (reading || state.get().next || shown?.aborted) return
    reading = true
    void bestEffort("unknown", nextSplitLink(session)).then((next) => {
      reading = false
      if (next && !shown?.aborted) set({ next })
    })
  }
  const create = async (form: RequestLinkForm, index: number) => {
    const info = await (await session.token?.ready())?.fetchTokenInformation()
    if (!info) throw new WalletError("wallet.notReady", "no token yet")
    const amountAtomic = form.amountInput.trim()
      ? parseEscrowAmount(form.amountInput, info.decimals).atomic
      : 0n
    await createSplit(
      session,
      { note: form.note, mineAtomic: 0n, shares: [{ payer: { open: true }, amountAtomic }] },
      index,
    )
  }
  return {
    state: state.readonly,
    url(form) {
      const { made, next } = state.get()
      return made?.key === formKey(form) ? made.url : next?.url
    },
    handOut(form) {
      const key = formKey(form)
      const { made, next } = state.get()
      if (made?.key === key || !next) return
      set({ made: { key, url: next.url }, next: undefined, failed: false })
      // Finishes after the screen goes: a link handed out is created all the same.
      void create(form, next.index).then(readNext, () => {
        if (state.get().made?.key === key) set({ made: undefined, failed: true })
        readNext()
      })
    },
    start(signal) {
      shown = signal
      readNext()
    },
  }
}
