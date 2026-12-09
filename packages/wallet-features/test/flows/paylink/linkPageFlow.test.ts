// @vitest-environment node
// The link codec's byte checks need one realm, which jsdom splits.
/**
 * The link page's flow: the hand-off of a signed-in browser, the link-opened report, and the status
 * reads it starts once the network is known, again on Retry.
 */
import { beforeEach, expect, it, vi } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import { Network } from "@obsidion/core/constants"
import {
  linkStatuses,
  memoryStore,
  queries,
  service as realService,
} from "@obsidion/front-core/headless"
import { openLinkPageFlow, type LinkPageSession } from "../../../src/flows/paylink/linkPageFlow"
import { readLinkStatus, type LinkStatus } from "../../../src/flows/paylink/linkStatus"
import type { PaymentLink } from "../../../src/paylink/types"
import { PAYLINK_FRAGMENT } from "../../fixtures/scanPayloads"

const tab = new Map<string, string>()
const tabStash = {
  get: (key: string) => tab.get(key) ?? null,
  set: (key: string, value: string) => void tab.set(key, value),
  remove: (key: string) => void tab.delete(key),
}
const links = {
  origin: "https://wallet.test",
  linkHost: false,
  emailLocked: false,
  requestOrigin: () => "https://request.test",
}

/** A real Service that builds once `up` runs, and builds again on `rebuild`. */
function service<T>(value: T) {
  const when = memoryStore(false)
  let next = value
  const built = realService(
    "fake",
    { from: [], when: when.readonly, retry: "manual" },
    async () => next,
  )
  return Object.assign(built, {
    up: () => when.set(true),
    rebuild: (v: T) => {
      next = v
      built.retry()
    },
  })
}

function world() {
  const paylinkEvent = vi.fn()
  const networkId = memoryStore<string | undefined>(undefined)
  const page = {
    config: {
      network: Network.SANDBOX,
      holdings: undefined,
      l1ChainId: 31337,
      profileRollupVersion: "1",
    },
    platform: {
      storage: { tabStash },
      links,
      telemetry: { paylinkEvent },
      errors: { report: vi.fn(), message: () => "" },
    },
    chain: { resolveTag: vi.fn() },
    networkId,
    noirWasm: () => Promise.resolve(),
  }
  /** Each read of the link's escrow, with the contracts it read through. */
  const reads: { contractService: unknown; answer: (link: PaymentLink) => void }[] = []
  const query = queries({ pace: createPace(), visible: memoryStore(true).readonly, now: Date.now })
  const services = { wallet: service({}), contractService: service({}) }
  const session = {
    page,
    ...services,
    linkStatus: linkStatuses(
      query,
      services,
      (fragment, held: LinkStatus | undefined, signal, chain): Promise<LinkStatus> =>
        readLinkStatus(
          session as never,
          chain as never,
          fragment,
          held,
          signal,
          (deps) =>
            new Promise<PaymentLink>((answer) =>
              reads.push({ contractService: deps.contractService, answer }),
            ),
        ),
    ),
  }
  const home = vi.fn()
  const open = (visitor = true, fragment = PAYLINK_FRAGMENT) => {
    const flow = openLinkPageFlow(
      { session: session as unknown as LinkPageSession, fragment, visitor },
      () => ({ home }),
    )
    const leave = new AbortController()
    flow.start(leave.signal)
    return { flow, leave: () => leave.abort() }
  }
  const up = async () => {
    networkId.set("0x" + "ab".repeat(20))
    session.wallet.up()
    session.contractService.up()
    await vi.advanceTimersByTimeAsync(0)
  }
  /** The last read answers. */
  const answer = async (link: PaymentLink) => {
    reads.at(-1)!.answer(link)
    await vi.advanceTimersByTimeAsync(0)
  }
  return { session, reads, home, paylinkEvent, open, up, answer }
}

beforeEach(() => {
  vi.useFakeTimers()
  tab.clear()
})

it("stashes the link and goes Home in a signed-in browser, and reads nothing", async () => {
  const w = world()
  const { flow } = w.open(false)
  await w.up()
  expect(flow.state.get().handoff).toBe(true)
  expect([...tab.values()]).toContain(PAYLINK_FRAGMENT)
  expect(w.home).toHaveBeenCalledOnce()
  expect(w.reads).toHaveLength(0)
  expect(w.paylinkEvent).not.toHaveBeenCalled()
})

it("shows a fragment that does not decode as no link, even in a signed-in browser", async () => {
  const w = world()
  const { flow } = w.open(false, "not-a-link")
  await w.up()
  expect(flow.state.get()).toMatchObject({ link: null, unsupported: false, handoff: false })
  expect(w.home).not.toHaveBeenCalled()
  expect(w.reads).toHaveLength(0)
})

it("reads the status once the network is known and the contracts are up, and keeps what it finds", async () => {
  const w = world()
  const { flow } = w.open()
  w.session.wallet.up()
  w.session.contractService.up()
  await vi.advanceTimersByTimeAsync(0)
  expect(w.reads).toHaveLength(0)
  await w.up()
  expect(w.reads).toHaveLength(1)
  const claimed = { ...flow.state.get().link!, status: "claimed" as const }
  await w.answer(claimed)
  expect(flow.state.get()).toMatchObject({ link: claimed, statusSettled: true, noteMissed: false })
  await vi.waitFor(() => expect(w.paylinkEvent).toHaveBeenCalledOnce())
})

it("reads again on Retry through the contracts as they are then, and not on a rebuild alone", async () => {
  const w = world()
  const { flow } = w.open()
  await w.up()
  const claimed = { ...flow.state.get().link!, status: "claimed" as const }
  await w.answer(claimed)
  const rebuilt = {}
  w.session.contractService.rebuild(rebuilt)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(w.reads).toHaveLength(1)
  flow.retryStatus()
  expect(flow.state.get()).toMatchObject({ statusSettled: false, noteMissed: false })
  await vi.advanceTimersByTimeAsync(0)
  expect(w.reads).toHaveLength(2)
  expect(w.reads[1].contractService).toBe(rebuilt)
})

it("reports the link's opening once, and reads again, across a restart of the page", async () => {
  const w = world()
  const { flow, leave } = w.open()
  await w.up()
  leave()
  const again = new AbortController()
  flow.start(again.signal)
  await vi.advanceTimersByTimeAsync(0)
  await vi.waitFor(() => expect(w.paylinkEvent).toHaveBeenCalledOnce())
  expect(w.reads).toHaveLength(2)
})
