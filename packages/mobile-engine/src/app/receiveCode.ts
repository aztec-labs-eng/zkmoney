// Receive's code on the page: the account's one request link anyone can pay, kept until it is paid,
// as the web wallet's Receive keeps it (`features/receive/useReceiveCode.ts`). front-core's
// ReceiveCode Service holds the rules. A Task here mints the code, mints it anew once stale and
// replaces a paid one, and the state says what paid it.
import { WalletError } from "@obsidion/core/errors"
import {
  createReceiveCodeService,
  createTurn,
  depositOwed,
  derived,
  fulfillingReceive,
  loadRecords,
  memoryStore,
  payerAddedToContacts,
  receiveCodeId,
  receivesForRequest,
  requestMoney,
  selectContactDirectory,
  task,
  watchRequestPayment,
  type Contacts,
  type MintedRequestLink,
  type PaidCode,
  type ReadonlyStore,
  type ReceiveCode,
  type ReceiveCodes,
  type Requests,
  type SipaDeposits,
  type Task,
  type Transfers,
} from "@obsidion/front-core"
import { PAYMENT_REQUEST_NOTE_MAX_LEN } from "@obsidion/sdk"
import type {
  EngineAmount,
  EngineReceiveCode,
  EngineRegistration,
  ReceiveCodeForm,
} from "../protocol"
import type { CodeRequestForm } from "./payments"

/** How often the code is read again and a failed mint is tried again, as the web wallet's Receive. */
const RETRY_MS = 10_000

export interface ReceiveCodeDeps {
  codes: ReceiveCodes
  requests: Pick<Requests, "view" | "all" | "add" | "cancel">
  /** The transfers by request id, which say what paid a code. */
  transfers: Pick<Transfers, "where">
  /** What a deposit to a code's address credited. A code holds no address until REQ.9. */
  sipaDeposits: Pick<SipaDeposits, "get">
  contacts: Pick<Contacts, "view">
  /** What a code's id names the rollup by. */
  networkId: string
  /** The account's L2 address: a code pinned to another is stale. */
  address: string
  /** The account's name once it is active, else undefined: a payer pays the name a code carries. */
  name: ReadonlyStore<string | undefined>
  /** A request for `tag`, not yet stored. */
  mint(tag: string, form: CodeRequestForm): Promise<MintedRequestLink>
  now: () => number
}

export interface AccountReceiveCode {
  /** The code as the app shows it. Absent while the name is not active, and until a code is minted. */
  state: ReadonlyStore<EngineReceiveCode | undefined>
  /** Every 10 s while the name is active: mints the code, mints a stale one anew, replaces a paid one. */
  task: Task
  set(form: ReceiveCodeForm): Promise<void>
  /** Drops the code's amount and note, as the web wallet's Receive opens. A plain code stays. */
  clear(): Promise<void>
  /** Leaves the paid state for the code minted after the payment. */
  showNext(): void
  /** Stops watching the code. */
  dispose(): void
}

/**
 * The name a code carries: none until the account's registrations load, nor while its registration
 * owes the deposit, as the web wallet's Receive withholds it.
 */
export const activeName = (
  name: ReadonlyStore<string | undefined>,
  registrations: ReadonlyStore<{ loaded: boolean }>,
  registration: ReadonlyStore<EngineRegistration | undefined>,
): ReadonlyStore<string | undefined> =>
  derived([name, registrations, registration], (tag, view, open) =>
    view.loaded && !(open?.stage !== undefined && depositOwed(open.stage)) ? tag : undefined,
  )

/** A private payment to the code minted for `tag`, which the state shows until Show code. */
interface Payment {
  tag: string
  code: ReceiveCode
  amount: EngineAmount
  payer?: string
  payerId?: string
}

export function openReceiveCode(deps: ReceiveCodeDeps): AccountReceiveCode {
  const { requests } = deps
  /** The code minted for `tag`, while it is unpaid. */
  const shown = memoryStore<{ tag: string; code: ReceiveCode } | undefined>(undefined)
  const payment = memoryStore<Payment | undefined>(undefined)
  /** A paid code whose next code is not minted yet. */
  let owed: ReceiveCode | undefined
  let stopWatch = () => {}

  const serviceFor = (tag: string) =>
    createReceiveCodeService({
      codes: deps.codes,
      id: receiveCodeId(deps.networkId, tag),
      requester: deps.address,
      // No address until the page keeps ready deposit addresses (REQ.9).
      readyAddress: async () => null,
      async mint(form) {
        const minted = await deps.mint(tag, form)
        // Stored before the code shows it, as the web wallet's: a payment then finds its request.
        await requests.add(minted.row)
        return minted
      },
      cancel: (requestId) => requests.cancel(requestId),
      // A code holds no address yet, so only its request reads it paid.
      paid: async (code) =>
        (await requests.all()).find((r) => r.id === code.requestId)?.status === "fulfilled",
    })

  const activeTag = () => {
    const tag = deps.name.get()
    if (!tag) throw new WalletError("contact.unavailable", "the account's name is not active yet")
    return tag
  }

  // One write at a time: two mints would show one code and leave the other's request behind.
  const write = createTurn()

  /** What the receive that paid `code` moved, or the dollars the watch read when it is gone. */
  const received = async (code: ReceiveCode, dollars: number): Promise<EngineAmount> => {
    const request = requests.view.get().find((r) => r.id === code.requestId)
    const rows = await loadRecords(deps.transfers.where("request", code.requestId.toLowerCase()))
    const receive = request && fulfillingReceive(request, receivesForRequest(rows, code.requestId))
    if (!receive) return { atomic: Math.round(dollars * 100).toString(), decimals: 2 }
    return { atomic: receive.amountAtomic.toString(), decimals: receive.token.decimals }
  }

  /** Mints the code that follows a paid one. A failure leaves it to the Task's next run. */
  const settleOwed = async (tag: string) => {
    if (!owed) return
    show(tag, await serviceFor(tag).next(owed, deps.now()))
    owed = undefined
  }

  const show = (tag: string, code: ReceiveCode) => {
    if (shown.get()?.code.requestId !== code.requestId) watch(tag, code)
    shown.set({ tag, code })
  }

  const watch = (tag: string, code: ReceiveCode) => {
    stopWatch()
    stopWatch = watchRequestPayment(code, {
      session: deps,
      contacts: () => selectContactDirectory(deps.contacts.view.get()).contacts,
      onPaid: (found) => {
        // At once, so no other write shows the paid code again or replaces it before it is owed.
        owed = code
        shown.set(undefined)
        void paid(tag, code, found).catch((e: unknown) =>
          console.warn("[receive] the paid code's next one was not minted:", e),
        )
      },
    })
  }

  const paid = async (tag: string, code: ReceiveCode, found: Omit<PaidCode, "hadAddress">) => {
    // A code without an address is paid by a private transfer alone; the Ethereum side is REQ.9's.
    if (found.via === "private") {
      payment.set({
        tag,
        code,
        amount: await received(code, found.amount),
        ...(found.payer && { payer: found.payer }),
        ...(found.payerId && { payerId: found.payerId }),
      })
    }
    await write(() => settleOwed(tag))
  }

  const reset = () => {
    stopWatch()
    stopWatch = () => {}
    shown.set(undefined)
    payment.set(undefined)
    owed = undefined
  }

  const state = derived(
    [deps.name, shown, payment, requests.view, deps.contacts.view] as const,
    (tag, held, paidWith, saved, book): EngineReceiveCode | undefined => {
      if (!tag) return undefined
      const paidHere = paidWith?.tag === tag ? paidWith : undefined
      const code = paidHere?.code ?? (held?.tag === tag ? held.code : undefined)
      const request = code && saved.find((r) => r.id === code.requestId)
      if (!code || !request) return undefined
      const { atomic, decimals } = requestMoney(request)
      // Approval can land after the payment shows, so `added` follows the contacts.
      const payer =
        paidHere?.payerId !== undefined
          ? selectContactDirectory(book).contacts.find((c) => c.id === paidHere.payerId)
          : undefined
      return {
        url: code.url,
        amount: { atomic: atomic.toString(), decimals },
        ...(code.note && { note: code.note }),
        expiresAt: code.expiresAt,
        ...(paidHere && {
          paid: {
            amount: paidHere.amount,
            via: "private" as const,
            ...(paidHere.payer && { payer: paidHere.payer, added: payerAddedToContacts(payer) }),
          },
        }),
      }
    },
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  )

  return {
    state,
    task: task("receiveCode", {
      needs: {},
      when: derived([deps.name], (tag) => tag !== undefined),
      every: RETRY_MS,
      backoff: { baseMs: RETRY_MS, maxMs: RETRY_MS },
      async run() {
        const tag = deps.name.get()
        if (!tag) return
        await write(async () => {
          // A new name carries a code of its own.
          const held = shown.get() ?? payment.get()
          if (held && held.tag !== tag) reset()
          if (owed) return settleOwed(tag)
          const code = shown.get()?.code
          // A paid code is its watch's to replace, so its payment shows first.
          const request = code && requests.view.get().find((r) => r.id === code.requestId)
          if (request?.status === "fulfilled") return
          show(tag, await serviceFor(tag).current(deps.now()))
        })
      },
    }),
    async set({ amount, note = "" }) {
      if (note.length > PAYMENT_REQUEST_NOTE_MAX_LEN)
        throw new WalletError(
          "invariant",
          `a note holds ${PAYMENT_REQUEST_NOTE_MAX_LEN} characters`,
        )
      const tag = activeTag()
      await write(async () => {
        await settleOwed(tag)
        const form = { amountInput: amount, noteInput: note }
        show(tag, await serviceFor(tag).setAmount(form, deps.now()))
      })
      payment.set(undefined)
    },
    async clear() {
      const tag = activeTag()
      await write(async () => {
        await settleOwed(tag)
        show(tag, await serviceFor(tag).open(deps.now()))
      })
      payment.set(undefined)
    },
    showNext: () => payment.set(undefined),
    dispose: reset,
  }
}
