// A signup flow over a real test session, with every outside call a spy.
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
/** The account a create builds; collecting its keys fails, which is no part of these tests. */
const built = { getAddress: () => ({ toString: () => `0x${"ab".repeat(32)}` }) }

let events: PasskeyCeremonyProps[] = []
let harness: Awaited<ReturnType<typeof passkeyTelemetryHarness>>
let ended: AbortController | undefined

/** Each test starts with a clean tab and no ceremony reports, and ends its flow and session. */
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

/** The passkey ceremony reports this test's flows sent. */
export const ceremonyEvents = () => events

/** Ends the last flow opened, as its screen going does. */
export const endFlow = () => ended?.abort()

/** A flow over the test session; every outside call is a spy or the test's own. */
export async function openSignup(
  drawTag = vi.fn(async () => ({ tag: "drawn", grantToken: "g" })),
  draftTag?: string,
  over: Partial<SignupInputs> = {},
  /** The front offers a backup at sign-up, so a passkey is held until the claim. */
  backupOffered = false,
  /** What the auth service and the outside calls answer from the flow's start. */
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
  /** The screen's latest render. */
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
  // The page's front always offers the backup; a test opts in to it.
  const { signupBackup: offered, ...base } = session.page.signupFront(session.page)
  const front = {
    ...base,
    ...(backupOffered && { signupBackup: offered }),
    discardPasskey: vi.fn(),
  }
  const flow = openSignupFlow({ session, front, io: io as never }, () => inputs)
  /** A rerender: a new inputs object, as the screen makes each render. */
  const rerender = (patch: Partial<SignupInputs>) => void (inputs = { ...inputs, ...patch })
  ended = new AbortController()
  flow.start(ended.signal)
  return { flow, io, front, gate, navigate, session, rerender }
}

/** The next create asks the browser once and waits for the test. */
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
