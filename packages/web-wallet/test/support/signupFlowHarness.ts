import { afterEach, beforeEach, vi } from "vitest"
import {
  createPasskeyTelemetry,
  type PasskeyCeremonyProps,
  type PasskeyRequestScope,
} from "@obsidion/passkey-web"
import {
  openSignupFlow,
  type SignupInputs,
} from "@obsidion/wallet-features/flows/onboarding/signupFlow"
import type { GateResult } from "@obsidion/wallet-features/flows/identity/ceremonyGate"
import type { BrowserPasskey } from "../../src/platform/browserPlatform"
import { scopeOfStatus } from "../../src/platform/auth/passkeyAttemptScope"
import { closeTestSession } from "./page"
import { pageHide, passkeyTelemetryHarness, type HeldRequest } from "./passkeyTelemetryHarness"
import { openTestSession } from "./session"

export const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const LAPTOP: GateResult<BrowserPasskey> = {
  choice: "computer",
  route: "this-device",
  reach: "ok",
  creation: { local: false, chromeTip: false },
  signal: new AbortController().signal,
}
const built = { getAddress: () => ({ toString: () => `0x${"ab".repeat(32)}` }) }

let events: PasskeyCeremonyProps[] = []
let harness: Awaited<ReturnType<typeof passkeyTelemetryHarness>>
let ended: AbortController | undefined

export function signupFlowHooks() {
  beforeEach(async () => {
    sessionStorage.clear()
    events = []
  })
  afterEach(() => {
    ended?.abort()
    pageHide()
    closeTestSession()
  })
}

export const ceremonyEvents = () => events

export const endFlow = () => ended?.abort()

export async function openSignup(
  drawTag = vi.fn(async () => ({ tag: "drawn", grantToken: "g" })),
  draftTag?: string,
  over: Partial<SignupInputs> = {},
  backupOffered = false,
  before: { auth?: object; io?: object } = {},
) {
  const session = openTestSession({
    wallet: { networkId: "0xnet" },
    contractService: {},
    auth: {
      useLaptopCreation: vi.fn(),
      recoverFromCache: async () => undefined,
      recordsStale: () => false,
      createdFacts: () => ({ securityKey: false }),
      lockOut: vi.fn(),
      ...before.auth,
    },
  })
  await session.registrations.ready
  const telemetry = createPasskeyTelemetry({
    send: (props) => void events.push(props),
    now: () => performance.now(),
    wallClock: () => Date.now(),
    capabilities: () => new Promise(() => {}),
  })
  harness = await passkeyTelemetryHarness(telemetry)
  const io = {
    telemetry: () => telemetry,
    fire: vi.fn(),
    fireOnboarding: vi.fn(),
    landing: vi.fn(),
    report: vi.fn(),
    drawTag,
    getClaimStatus: vi.fn(async (): Promise<"reserved" | "claimed"> => "reserved"),
    makePasskey: vi.fn(),
    saveMadeAccount: vi.fn(async () => built),
    claimTag: vi.fn(),
    reuse: vi.fn(),
    viewLink: vi.fn(async () => ({ flavor: "direct" })),
    claimLink: vi.fn(async () => {}),
    ticketActivation: vi.fn(() => ({ state: "ready", stash: { fragment: "frag" } })),
    ...before.io,
  }
  const gate = { gate: vi.fn(async () => LAPTOP), cancel: vi.fn(), dismiss: vi.fn() }
  const navigate = vi.fn()
  let inputs: SignupInputs = {
    navigate,
    gate,
    ticketHeld: false,
    embedded: draftTag !== undefined,
    draftTag,
    ticketSignup: false,
    pathname: "/claim",
    params: new URLSearchParams(),
    ...over,
  }
  const { signupBackup: offered, ...base } = session.page.signupFront(session.page)
  const front = {
    ...base,
    ...(backupOffered && { signupBackup: offered }),
    discardPasskey: vi.fn(),
  }
  const flow = openSignupFlow({ session, front, io: io as never }, () => inputs)
  const rerender = (patch: Partial<SignupInputs>) => void (inputs = { ...inputs, ...patch })
  ended = new AbortController()
  flow.start(ended.signal)
  return { flow, io, front, gate, navigate, session, rerender }
}

export function heldCreate(io: { makePasskey: ReturnType<typeof vi.fn> }) {
  const held: { request?: HeldRequest; signal?: AbortSignal } = {}
  io.makePasskey.mockImplementationOnce(
    async (_a: unknown, status: unknown, _h: unknown, opts: { signal: AbortSignal }) => {
      held.signal = opts.signal
      held.request = harness.request(
        "create",
        undefined,
        scopeOfStatus(status) as PasskeyRequestScope,
      )
      await held.request.settled
      return { credentialId: "made" }
    },
  )
  return held
}
