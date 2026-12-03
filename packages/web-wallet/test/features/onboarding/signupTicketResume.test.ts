// @vitest-environment node
// A ticket signup an earlier visit bound to its account, completed on this one.
// The link codec's byte checks need one realm, which jsdom splits.
import { afterEach, expect, it, vi } from "vitest"
import { saveTicketSignupAccount, stashTicketSignup } from "@obsidion/front-core"
import { createPasskeyTelemetry } from "@obsidion/passkey-web"
import {
  openSignupFlow,
  type SignupInputs,
} from "@obsidion/wallet-features/flows/onboarding/signupFlow"
import { linkIdentity } from "@obsidion/wallet-features/flows/paylink/linkIdentity"
import { writeDeviceKeys } from "../../../src/platform/storage/deviceKeys"
import { tabStash } from "../../../src/platform/storage/tabStash"
import { PAYLINK_FRAGMENT } from "../../../../wallet-features/test/fixtures/scanPayloads"
import { closeTestSession, testCore } from "../../support/page"
import {
  pendingRecord,
  registrationTerms,
  seedRegistration,
} from "../../support/registrationFixtures"
import { openTestSession } from "../../support/session"

const tab = new Map<string, string>()
vi.stubGlobal("sessionStorage", {
  getItem: (key: string) => tab.get(key) ?? null,
  setItem: (key: string, value: string) => void tab.set(key, value),
  removeItem: (key: string) => void tab.delete(key),
})
const ended = new AbortController()
afterEach(() => {
  ended.abort()
  closeTestSession()
})

it("reports the completion of a ticket signup an earlier visit bound to its account as resumed", async () => {
  await writeDeviceKeys(testCore().database, { storageId: "a1", msk: "0x01" })
  const paylinkId = linkIdentity(PAYLINK_FRAGMENT)
  const record = pendingRecord({ terms: registrationTerms({ paylinkId, paylinkFunded: true }) })
  await seedRegistration(record)
  await saveTicketSignupAccount(testCore(), "localhost", paylinkId, {
    credentialId: "cred",
    l2Address: record.l2Address,
    tag: record.tag,
  })
  stashTicketSignup(tabStash, {
    fragment: PAYLINK_FRAGMENT,
    schedule: { fee: "1", minDeposit: "2" },
  })
  const session = openTestSession({
    wallet: { networkId: "0xnet" },
    contractService: {},
    auth: { recoverFromCache: async () => undefined, recordsStale: () => false },
  })
  await session.registrations.ready
  const io = {
    telemetry: () =>
      createPasskeyTelemetry({
        send: () => {},
        now: () => performance.now(),
        wallClock: () => Date.now(),
        capabilities: () => new Promise(() => {}),
      }),
    fire: vi.fn(),
    fireOnboarding: vi.fn(),
    landing: vi.fn(),
    report: vi.fn(),
  }
  const inputs: SignupInputs = {
    navigate: vi.fn(),
    gate: { gate: vi.fn(), cancel: vi.fn(), dismiss: vi.fn() },
    ticketHeld: false,
    embedded: false,
    ticketSignup: true,
    pathname: "/claim",
    params: new URLSearchParams(),
  }
  const flow = openSignupFlow(
    { session, front: session.page.signupFront(session.page), io: io as never },
    () => inputs,
  )
  flow.start(ended.signal)
  expect(flow.state.get().step).toBe("pending")
  await flow.enterPastClaim(record.tag)
  const completed = io.fireOnboarding.mock.calls
    .filter(([e]) => e === "onboarding_completed")
    .map(([, p]) => p)
  expect(completed).toEqual([expect.objectContaining({ resumed: true })])
})
