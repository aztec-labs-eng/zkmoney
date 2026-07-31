/**
 * The mobile half of the optimistic-onboarding contract, driven through the real session/resume
 * machine with the dep shape `useOxideAccountRegistration` supplies. What is mobile-specific — and
 * therefore pinned here rather than in the front-core suite:
 *
 *  - records are created with `l2SetupComplete`, since mobile has no ClaimFPC step tied to them,
 *    so a terminal close never leaves a NameClaim sitting in plain storage;
 *  - detection runs with the Keychain LOCKED — the lazy sign-deps provider returns null and the
 *    tick must still read the chain while consuming zero retry budget;
 *  - a resumable bundle outcome lands as claimed-pending, never as a failed claim.
 */

import { beforeEach, describe, expect, it, vi } from "vitest"
import { zeroAddress, type Address, type Hex } from "viem"
import {
  resumeOxideRegistration,
  startOxideRegistrationSession,
  type OxideRegistrationEnv,
} from "@obsidion/front-core"

import {
  freshPendingRegistrationStore,
  resetPendingRegistrationStore,
  REG_L2_ADDRESS,
} from "../helpers/pendingRegistration"

const OXIDE_ACCOUNT = "0x00000000000000000000000000000000000000aa" as Address
const OTHER_ACCOUNT = "0x00000000000000000000000000000000000000bb" as Address
const USER_OP_HASH = `0x${"ab".repeat(32)}` as Hex
const DOMAIN_SIG = `0x${"ce".repeat(65)}` as Hex
const SECRET = { toString: () => `0x${"11".repeat(32)}` }

const ENV: OxideRegistrationEnv = {
  registry: "0x0000000000000000000000000000000000000001" as Address,
  factory: "0x0000000000000000000000000000000000000002" as Address,
  entryPoint: "0x0000000000000000000000000000000000000003" as Address,
  ensDomain: "oxidestaging.eth",
  resolver: "0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871" as Address,
  rollupVersion: 3n,
  l1ChainId: 11155111,
}

const SPONSORED = {
  accountGasLimits: `0x${"06".repeat(32)}` as Hex,
  preVerificationGas: "50000",
  gasFees: `0x${"07".repeat(32)}` as Hex,
  paymasterAndData: "0xbeef" as Hex,
  validUntil: "0",
  validAfter: "0",
}

function makeL1(owner: Address = zeroAddress) {
  return {
    predictAccountAddress: vi.fn(async () => OXIDE_ACCOUNT),
    getAccountNonce: vi.fn(async () => 0n),
    readUserAddress: vi.fn(async () => owner),
    getUser: vi.fn(async () => ({ nameHash: `0x${"00".repeat(32)}` as Hex, l2Address: REG_L2_ADDRESS })),
    getUserOpHash: vi.fn(async () => USER_OP_HASH),
    getAuthKeys: vi.fn(async () => []),
    getCode: vi.fn(async () => undefined),
  }
}

function makeAccountService() {
  return {
    signDomain: vi.fn(async () => ({ signature: DOMAIN_SIG, nonce: "1", deadline: "999" })),
    sponsor: vi.fn(async () => SPONSORED),
    bundle: vi.fn(async () => ({ userOpHash: USER_OP_HASH })),
    receipt: vi.fn(async () => ({ receipt: null })),
  }
}

/** The shape `useOxideAccountRegistration` builds for the optimistic session. */
function sessionDeps(pendingStore: ReturnType<typeof freshPendingRegistrationStore>) {
  const l1 = makeL1()
  const accountService = makeAccountService()
  return {
    l1,
    accountService,
    deps: {
      tag: "alice",
      env: ENV,
      masterSecret: SECRET,
      l2Address: REG_L2_ADDRESS,
      accountService,
      attest: { ensureRegisteredKey: vi.fn(async () => "key-1") },
      l1,
      pendingStore,
      l2SetupComplete: true,
      resolveLocalTag: async () => null,
    } as never,
  }
}

beforeEach(() => {
  resetPendingRegistrationStore()
})

describe("mobile optimistic session", () => {
  it("stamps l2SetupComplete so a terminal close keeps no NameClaim in plain storage", async () => {
    const store = freshPendingRegistrationStore()
    const { deps } = sessionDeps(store)
    const result = await startOxideRegistrationSession(deps)

    expect(result.status).toBe("submitted")
    const record = store.get(OXIDE_ACCOUNT)
    expect(record?.l2SetupComplete).toBe(true)
    expect(record?.claim).toBeDefined()
    expect(record?.userOpHash).toBe(USER_OP_HASH)

    await store.close(OXIDE_ACCOUNT, "confirmed")
    expect(store.get(OXIDE_ACCOUNT)?.claim).toBeUndefined()
  })

  it("reports a lost bundle response as claimed-pending, keeping the poll bookmark", async () => {
    const store = freshPendingRegistrationStore()
    const { deps, accountService } = sessionDeps(store)
    accountService.bundle.mockRejectedValueOnce(new Error("socket hang up"))

    const result = await startOxideRegistrationSession(deps)

    expect(result.status).toBe("pending_ambiguous")
    const record = store.get(OXIDE_ACCOUNT)
    expect(record?.phase).toBe("submitted")
    expect(record?.attempt?.userOpHash).toBe(USER_OP_HASH)
  })
})

describe("mobile resume tick", () => {
  /** Detection deps as built with the wallet locked: read-only routes, public RPC, no secret. */
  function resumeDeps(owner: Address, getSignDeps: () => Promise<null>) {
    const l1 = makeL1(owner)
    const readClient = {
      status: vi.fn(async () => ({ deployed: false, registered: false })),
      receipt: vi.fn(async () => ({ receipt: null })),
    }
    return { l1, readClient, getSignDeps: vi.fn(getSignDeps) }
  }

  it("reads the chain with the Keychain locked and consumes no retry budget", async () => {
    const store = freshPendingRegistrationStore()
    await startOxideRegistrationSession(sessionDeps(store).deps)

    const { l1, readClient, getSignDeps } = resumeDeps(zeroAddress, async () => null)
    // Past the submit window, so the tick reaches the re-sign branch and finds no secret.
    await store.upsert(OXIDE_ACCOUNT, {
      submittedAt: Date.now() - 10 * 60_000,
      startTime: Date.now() - 10 * 60_000,
    })

    const outcome = await resumeOxideRegistration({
      env: ENV,
      l1,
      readClient,
      pendingStore: store,
      getSignDeps,
      resolveLocalTag: async () => null,
    } as never)

    expect(outcome).toBe("pending")
    expect(l1.readUserAddress).toHaveBeenCalled()
    expect(getSignDeps).toHaveBeenCalledTimes(1)
    expect(store.get(OXIDE_ACCOUNT)?.retries).toBe(0)
    expect(store.get(OXIDE_ACCOUNT)?.phase).toBe("submitted")
  })

  it("confirms from the chain reads alone, without loading any secret", async () => {
    const store = freshPendingRegistrationStore()
    await startOxideRegistrationSession(sessionDeps(store).deps)

    const { l1, readClient, getSignDeps } = resumeDeps(OXIDE_ACCOUNT, async () => null)
    const outcome = await resumeOxideRegistration({
      env: ENV,
      l1,
      readClient,
      pendingStore: store,
      getSignDeps,
      resolveLocalTag: async () => null,
    } as never)

    expect(outcome).toBe("confirmed")
    expect(getSignDeps).not.toHaveBeenCalled()
    expect(store.get(OXIDE_ACCOUNT)?.claim).toBeUndefined()
  })

  it("closes failed_taken when the name went to someone else", async () => {
    const store = freshPendingRegistrationStore()
    await startOxideRegistrationSession(sessionDeps(store).deps)

    const { l1, readClient, getSignDeps } = resumeDeps(OTHER_ACCOUNT, async () => null)
    const outcome = await resumeOxideRegistration({
      env: ENV,
      l1,
      readClient,
      pendingStore: store,
      getSignDeps,
      resolveLocalTag: async () => null,
    } as never)

    expect(outcome).toBe("taken")
    expect(store.get(OXIDE_ACCOUNT)?.phase).toBe("failed_taken")
    expect(store.get(OXIDE_ACCOUNT)?.claim).toBeUndefined()
  })
})
