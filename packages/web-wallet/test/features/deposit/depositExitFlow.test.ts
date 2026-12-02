// @vitest-environment node
/**
 * The exit modal's flow over a test session and exits the case answers: the wallet's one request,
 * the registration's sign-in, the refusals the sheet shows, the faults it reports, and the sweep a
 * recovery sheet offers once a read clears it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { closeTestSession } from "../../support/page"
import type { Address, Hex } from "viem"
import { WalletError } from "@obsidion/core/errors"
import {
  memoryStore,
  type PendingRegistrationRecord,
  type SipaDeposit,
  type SipaProcessingState,
} from "@obsidion/front-core"
import { phoneRequired } from "@obsidion/passkey-web"
import type { ErrorModalPayload } from "../../../src/errors/errorModal"
import { onReported } from "../../support/errors"
import { errorMessage } from "../../../src/errors/catalog"
import {
  openDepositExitFlow,
  refusedNote,
  type DepositExitDeps,
  type DepositExitInputs,
  type ExitAction,
} from "@obsidion/wallet-features/flows/deposit/depositExitFlow"
import { signInDeps } from "../../../src/app/signInDeps"
import { askRules } from "../../../src/app/askRules"
import { gateCancelled } from "@obsidion/wallet-features/flows/identity/ceremonyGate"
import { seedRegistration } from "../../support/registrationFixtures"
import { openTestSession } from "../../support/session"

type Exits = DepositExitDeps["exits"]
type Opts = Parameters<Exits["sweep"]>[1]

const HASH = `0x${"5e".repeat(32)}` as Hex
const ACCOUNT = "0x00000000000000000000000000000000000000aa" as Address
const STUCK = {
  sipaAddress: "0x000000000000000000000000000000000000d0d0",
  recipientL2Address: `0x${"aa".repeat(32)}`,
  l1ChainId: 11155111,
  amount: "18",
  tokenSymbol: "DAI",
  phase: "sweeping",
  startTime: 0,
} as unknown as SipaDeposit
const HELD = { blocker: { kind: "capacity", observedAt: 0 } } as SipaProcessingState
const CLEARED = { reason: { kind: "processing" } } as SipaProcessingState

/** An exit the case answers later, with the options it was run with. */
function answered() {
  const calls: { opts: Opts; resolve(hash: Hex): void; reject(e: unknown): void }[] = []
  const run = (_record: unknown, opts: Opts) =>
    new Promise<Hex>((resolve, reject) => calls.push({ opts, resolve, reject }))
  return { run, calls }
}

const states = memoryStore<ReadonlyMap<string, SipaProcessingState>>(new Map())
const reported: ErrorModalPayload[] = []
let unsubscribe = () => {}
beforeEach(async () => {
  states.set(new Map())
  reported.length = 0
  unsubscribe = onReported((payload) => reported.push(payload))
  const stateFor = (address: string) => states.get().get(address.toLowerCase())
  await openTestSession({
    wallet: {},
    sipaProcessingObserver: { states: states.readonly, stateFor },
  }).registrations.ready
})
afterEach(() => {
  unsubscribe()
  closeTestSession()
})

function world({
  inputs = {},
  exits = {},
  action = "sweep",
}: {
  inputs?: Partial<DepositExitInputs>
  exits?: Partial<Exits>
  action?: ExitAction
} = {}) {
  const session = openTestSession()
  const cancelGate = vi.fn()
  const recovered: Hex[] = []
  const closed = vi.fn()
  const latest: DepositExitInputs = {
    ready: true,
    from: ACCOUNT,
    reason: "stuck",
    sweepable: false,
    registered: false,
    gate: () => Promise.reject(gateCancelled()),
    cancelGate,
    onRecovered: (hash) => void recovered.push(hash),
    onClose: closed,
    ...inputs,
  }
  const unexpected = () => Promise.reject(new Error("not this exit"))
  const flow = openDepositExitFlow(
    {
      session,
      record: STUCK,
      action,
      rules: askRules,
      signInDeps,
      exits: {
        recover: unexpected,
        sweep: async () => HASH,
        registrationSweep: unexpected,
        signIn: unexpected,
        ...exits,
      },
    },
    () => latest,
  )
  const screen = new AbortController()
  flow.start(screen.signal)
  return { flow, session, screen, cancelGate, recovered, closed }
}

describe("an exit's run", () => {
  it("returns to the form after a wallet rejection, reporting nothing, and a retry lands its hash", async () => {
    let tries = 0
    const sweep = async () => {
      if (++tries === 1) throw { code: 4001, message: "User rejected the request." }
      return HASH
    }
    const { flow } = world({ exits: { sweep } })
    await flow.run("sweep")
    expect(flow.state.get().phase).toBe("form")
    expect(reported).toEqual([])
    await flow.run("sweep")
    expect(flow.state.get()).toMatchObject({ phase: "done", txHash: HASH })
  })

  it("keeps a refused sweep on the sheet instead of reporting a fault", async () => {
    const refusal = new WalletError("sweep.capacity")
    const { flow } = world({ exits: { sweep: () => Promise.reject(refusal) } })
    await flow.run("sweep")
    expect(flow.state.get()).toMatchObject({ phase: "form", refused: refusal })
    expect(reported).toEqual([])
  })

  it("words a refusal from the catalog, never from the error's own message", () => {
    const wordless = new WalletError("tx.failed")
    const { errors } = openTestSession().page.platform
    expect(refusedNote(wordless, errors)).toBe(errorMessage(wordless))
    expect(refusedNote(wordless, errors)).not.toBe(wordless.message)
  })

  it("hands a recovery's hash to the caller, and never a sweep's", async () => {
    const recovery = `0x${"ab".repeat(32)}` as Hex
    const { flow, recovered } = world({ exits: { recover: async () => recovery } })
    await flow.run("sweep")
    expect(recovered).toEqual([])
    await flow.run("recover")
    expect(recovered).toEqual([recovery])
  })

  it("closes on a deposit already swept, and reports any other fault under its exit", async () => {
    const swept = world({
      exits: { sweep: () => Promise.reject(new WalletError("deposit.alreadySwept")) },
    })
    await swept.flow.run("sweep")
    expect(swept.closed).toHaveBeenCalledOnce()
    expect(reported).toHaveLength(1)

    const failing = world({ exits: { recover: () => Promise.reject(new Error("rpc down")) } })
    await failing.flow.run("recover")
    expect(failing.closed).not.toHaveBeenCalled()
    expect(reported.map((p) => [p.context, !!p.showReport])).toEqual([
      ["deposit:sweep", false],
      ["deposit:recovery", true],
    ])
  })

  it("runs nothing until the paid address is ready", async () => {
    const { flow } = world({ inputs: { ready: false }, exits: { sweep: unanswered } })
    await flow.run("sweep")
    expect(flow.state.get().phase).toBe("form")
    expect(reported).toEqual([])
  })
})

const unanswered = () => Promise.reject(new Error("ran while not ready"))

describe("the wallet's one request", () => {
  it("goes back to the form while the wallet holds the request, and a late rejection reports nothing", async () => {
    const wallet = answered()
    const { flow } = world({ exits: { sweep: wallet.run } })
    const running = flow.run("sweep")
    wallet.calls[0]!.opts.onStage!("signing")
    flow.cancelPrompt()
    expect(flow.state.get()).toMatchObject({ phase: "form", stage: undefined })
    wallet.calls[0]!.reject(new Error("wallet closed"))
    await running
    expect(flow.state.get().phase).toBe("form")
    expect(reported).toEqual([])
  })

  it("refuses a second exit while the wallet holds the first, then lands the first's late hash", async () => {
    const wallet = answered()
    const { flow } = world({ exits: { sweep: wallet.run } })
    const running = flow.run("sweep")
    flow.cancelPrompt()
    await flow.run("sweep")
    expect(wallet.calls).toHaveLength(1)
    expect(flow.state.get().refused).toMatchObject({ code: "wallet.promptOpen" })
    wallet.calls[0]!.resolve(HASH)
    await running
    expect(flow.state.get()).toMatchObject({ phase: "done", txHash: HASH })
  })

  it("frees the request once the exit is confirming, before its receipt lands", () => {
    const wallet = answered()
    const { flow, session } = world({ exits: { sweep: wallet.run } })
    void flow.run("sweep")
    expect(session.page.walletPrompt.request.get()).toBeDefined()
    wallet.calls[0]!.opts.onStage!("confirming")
    expect(session.page.walletPrompt.request.get()).toBeUndefined()
    expect(flow.state.get()).toMatchObject({ phase: "working", stage: "confirming" })
  })
})

describe("a registration-backed deposit", () => {
  const registration = (over: Partial<PendingRegistrationRecord> = {}) =>
    seedRegistration({
      account: ACCOUNT,
      tag: "alice",
      nameHash: `0x${"77".repeat(32)}` as Hex,
      l2Address: STUCK.recipientL2Address as Hex,
      r1Key: { qx: `0x${"a1".repeat(32)}`, qy: `0x${"a2".repeat(32)}` },
      credentialId: "Y3JlZC1pZC0wMDE",
      l1ChainId: 11155111,
      sipaAddress: STUCK.sipaAddress,
      fee: "1",
      beneficiary: ACCOUNT,
      depositToken: "0x00000000000000000000000000000000000000d4" as Hex,
      broadcast: true,
      phase: "awaiting_deposit",
      retries: 0,
      startTime: Date.now(),
      ...over,
    })
  const signingIn = () => {
    const signals: AbortSignal[] = []
    const signIn = (...args: unknown[]) => {
      signals.push(args[5] as AbortSignal)
      return new Promise<never>(() => {})
    }
    return { signIn, signals }
  }

  it("returns to the form with nothing reported when the sign-in is cancelled", async () => {
    await registration()
    const { flow } = world({
      inputs: { registered: true },
      exits: { signIn: () => Promise.reject(gateCancelled()) },
    })
    await flow.run("sweep")
    expect(flow.state.get()).toMatchObject({ phase: "form", refusal: undefined })
    expect(reported).toEqual([])
  })

  it("keeps a passkey policy's refusal on the sheet, never the report modal", async () => {
    await registration()
    const refusal = phoneRequired()
    const { flow } = world({
      inputs: { registered: true },
      exits: { signIn: () => Promise.reject(refusal) },
    })
    await flow.run("sweep")
    expect(flow.state.get()).toMatchObject({
      phase: "form",
      refusal: { name: "passkey.phoneRequired", message: errorMessage(refusal) },
    })
    expect(reported).toEqual([])
  })

  it("keeps a passkey policy's refusal when a later exit finds the wallet holding a request", async () => {
    await registration()
    const refusal = phoneRequired()
    const { flow, session } = world({
      inputs: { registered: true },
      exits: { signIn: () => Promise.reject(refusal) },
    })
    await flow.run("sweep")
    session.page.walletPrompt.begin()
    session.page.walletPrompt.cancel()
    await flow.run("sweep")
    expect(flow.state.get().refused).toMatchObject({ code: "wallet.promptOpen" })
    expect(flow.state.get().refusal).toEqual({
      name: "passkey.phoneRequired",
      message: errorMessage(refusal),
    })
  })

  it("stops before the passkey when the registration settled while the sheet was open", async () => {
    await registration({ sweepTxHash: HASH })
    const { signIn, signals } = signingIn()
    const { flow } = world({ inputs: { registered: true }, exits: { signIn } })
    await flow.run("sweep")
    expect(signals).toEqual([])
    expect(reported.map((p) => p.context)).toEqual(["registration:sweep"])
  })

  it("ends the sign-in when the sheet goes", async () => {
    await registration()
    const { signIn, signals } = signingIn()
    const { flow, screen, cancelGate } = world({ inputs: { registered: true }, exits: { signIn } })
    void flow.run("sweep")
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    screen.abort()
    expect(signals[0]!.aborted).toBe(true)
    expect(cancelGate).toHaveBeenCalled()
  })
})

describe("the sweep a recovery sheet offers", () => {
  const read = (state: SipaProcessingState) => states.set(new Map([[STUCK.sipaAddress, state]]))

  it("offers the sweep once a read clears what held it, unless a recovery started first", async () => {
    read(HELD)
    const sheet = world({ inputs: { sweepable: true }, action: "recover" })
    expect(sheet.flow.state.get().revealed).toBe(false)
    read(CLEARED)
    expect(sheet.flow.state.get().revealed).toBe(true)

    read(HELD)
    const recovering = world({
      inputs: { sweepable: true },
      exits: { recover: () => Promise.reject(new Error("wallet unreachable")) },
      action: "recover",
    })
    await recovering.flow.run("recover")
    read(CLEARED)
    expect(recovering.flow.state.get().revealed).toBe(false)
  })

  it("never offers it on a sheet that cannot sweep, or for a deposit no longer waiting", () => {
    read(CLEARED)
    expect(world({ action: "recover" }).flow.state.get().revealed).toBe(false)
    states.set(new Map())
    const settled = world({ inputs: { sweepable: true }, action: "recover" })
    expect(settled.flow.state.get().revealed).toBe(false)
  })
})
