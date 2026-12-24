// @vitest-environment node
// A ticket signup an earlier visit bound to its account, completed on this one.
// The link codec's byte checks need one realm, which jsdom splits.
import { afterEach, expect, it, vi } from "vitest"
import { zeroAddress, type Address, type PublicClient } from "viem"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { OxideEnvTuple } from "@obsidion/core/types"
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
import { assignReads } from "../../support/fakeReads"
import { closeTestSession, seedDeviceKeys, testCore } from "../../support/page"
import {
  earnedTerms,
  FAR_DEADLINE,
  nameClaim,
  pendingRecord,
  registrationTerms,
  seedRegistration,
  seedRegistrationRail,
  SIPA,
  storedRegistration,
} from "../../support/registrationFixtures"
import { openTestSession } from "../../support/session"

const tab = new Map<string, string>()
vi.stubGlobal("sessionStorage", {
  getItem: (key: string) => tab.get(key) ?? null,
  setItem: (key: string, value: string) => void tab.set(key, value),
  removeItem: (key: string) => void tab.delete(key),
})
let ended: AbortController
afterEach(() => {
  ended.abort()
  closeTestSession()
  vi.unstubAllGlobals()
})

/** A returning visitor's session and its sign-up flow. */
async function returning() {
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
    reuse: vi.fn(),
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
  ended = new AbortController()
  flow.start(ended.signal)
  return { session, io, flow }
}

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
  const { flow, io } = await returning()
  expect(flow.state.get().step).toBe("pending")
  await flow.enterPastClaim(record.tag)
  const completed = io.fireOnboarding.mock.calls
    .filter(([e]) => e === "onboarding_completed")
    .map(([, p]) => p)
  expect(completed).toEqual([expect.objectContaining({ resumed: true })])
})

it("saves a retry's fresh quote on the address the deployment moved the registration to", async () => {
  await seedDeviceKeys({ storageId: "a1", msk: "0x01" })
  const record = pendingRecord({
    retiredAt: 1,
    broadcast: false,
    terms: registrationTerms({ deadline: 1, paylinkFunded: true, paylinkId: "link-1" }),
  })
  await seedRegistration(record)
  await seedRegistrationRail(record, { phase: "broadcast", heldBalance: "0" })
  vi.stubGlobal("fetch", async () =>
    Response.json(nameClaim({ terms: earnedTerms({ ticket: true, minDeposit: "0" }) })),
  )
  const { session, io, flow } = await returning()
  const CONTRACT = `0x${"c0".repeat(20)}` as Address
  const MOVED = `0x${"d7".repeat(20)}` as Address
  const tuple = {
    version: "v6",
    portal: CONTRACT,
    token: CONTRACT,
    feeToken: CONTRACT,
    l2Token: `0x${"01".repeat(32)}`,
    rollupVersion: "1",
    registry: CONTRACT,
    depositSIPAFactory: `0x${"fd".repeat(20)}`,
    registrationSIPAFactory: `0x${"fa".repeat(20)}`,
    forwardingTable: `0x${"fb".repeat(20)}`,
  } as OxideEnvTuple
  // Nobody holds the name, and the deployment's factory mints another address for it.
  const answers: Record<string, unknown> = {
    ownerOf: zeroAddress,
    nameOf: `0x${"00".repeat(32)}`,
    predictAccountAddress: record.account,
    predictSIPA: MOVED,
    isRegistrationFactory: true,
  }
  assignReads(session.page.chain, {
    oxideTuple: () => tuple,
    oxideEnv: () => ({
      tuple,
      publicClient: {
        readContract: async ({ functionName }: { functionName: string }) =>
          answers[functionName] ?? CONTRACT,
        getCode: async () => "0x",
      } as unknown as PublicClient,
      env: {
        registry: CONTRACT,
        factory: CONTRACT,
        ensDomain: "zk.money",
        resolverOperator: CONTRACT,
        rollupVersion: 1n,
        l1ChainId: 1,
        feeToken: record.depositToken,
        namePortalRecipient: `0x${"00".repeat(32)}`,
      },
    }),
  })
  const webauthnData = { credentialId: record.credentialId }
  Object.assign(session.accountRecord!, { get: async () => ({ signKeyConfig: { webauthnData } }) })
  io.reuse.mockResolvedValueOnce({
    account: {
      getAddress: () => ({ toString: () => record.l2Address }),
      getAuthProvider: () => ({
        getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)],
      }),
    },
    secretKey: new Fr(123n),
    pubkeyHex: `${"a1".repeat(32)}${"a2".repeat(32)}`,
  })

  await flow.retryClaim()

  expect((await storedRegistration(SIPA))?.terms?.deadline).toBe(1)
  expect(await storedRegistration(MOVED)).toMatchObject({
    phase: "awaiting_deposit",
    terms: { deadline: Number(FAR_DEADLINE), paylinkId: "link-1" },
  })
})
