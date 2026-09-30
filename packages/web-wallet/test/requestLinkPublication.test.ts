import { afterEach, beforeEach, expect, it, vi } from "vitest"

const SIPA = `0x${"5a".repeat(20)}`
const addressPublished = vi.fn<() => Promise<boolean>>()
vi.mock("@obsidion/front-core", async (actual) => ({
  ...(await actual<object>()),
  mintRequestLink: (args: object) => ({ row: args }),
}))
vi.mock("../src/features/deposit/sipaGateway", () => ({
  getSipaDepositGateway: () => ({
    depositAddress: async () => ({
      address: SIPA,
      publish: () => Promise.reject(new RegistrationPendingError({ pending: "message" })),
    }),
    addressPublished,
  }),
}))

const { createPublishedRequestLink } = await import("../src/features/requests/requestLinkCreation")
const { RegistrationPendingError } = await import("../src/features/onboarding/registrationRail")
const { userFlowActive } = await import("../src/features/provingGate")
let rows: unknown[] = []
const onWaiting = vi.fn()
const create = (signal: AbortSignal) =>
  createPublishedRequestLink(
    { handle: "alice", obsidionWallet: {} as never, contractService: {} as never },
    {} as never,
    { onStage: () => {}, onWaiting, signal },
    { add: async (row) => void rows.push(row) },
  )

beforeEach(() => {
  vi.useFakeTimers()
  rows = []
})
afterEach(() => vi.useRealTimers())

it("stores the link only after the deferred broadcast lands, outside the flow gate", async () => {
  const gateOpen: boolean[] = []
  addressPublished.mockImplementation(async () => gateOpen.push(!userFlowActive()) > 1)
  void create(new AbortController().signal)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(onWaiting).toHaveBeenCalledOnce()
  expect(rows).toEqual([])
  await vi.advanceTimersByTimeAsync(10_000)
  expect(rows).toEqual([{ sipaAddress: SIPA, now: Date.now() }])
  expect(gateOpen).toEqual([true, true])
})

it("stores nothing when the person leaves while it waits", async () => {
  addressPublished.mockResolvedValue(false)
  const controller = new AbortController()
  const outcome = create(controller.signal).catch((reason: unknown) => reason)
  await vi.advanceTimersByTimeAsync(10_000)
  controller.abort("left")
  expect(await outcome).toBe("left")
  addressPublished.mockResolvedValue(true)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(rows).toEqual([])
})
