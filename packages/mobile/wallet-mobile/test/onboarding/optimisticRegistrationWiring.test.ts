/**
 * The mobile half of the registration-by-deposit contract, driven through the real resume machine
 * with the dep shape `useOxideRegistrationResume` supplies. What is mobile-specific — and therefore
 * pinned here rather than in the front-core suite:
 *
 *  - the register path is explicitly unsupported until the deposit flow is ported: it fails fast
 *    with `MobileRegistrationUnsupportedError`, never a half-driven session;
 *  - detection runs with the Keychain LOCKED — the mobile `getSignDeps` returns null and the tick
 *    still reads the chain while consuming zero retry budget;
 *  - confirmation and the lost-name close come from chain reads alone (no secret loaded).
 */

import { beforeEach, describe, expect, it, vi } from "vitest"
import { zeroAddress, type Address, type Hex } from "viem"
import {
  resumeOxideRegistration,
  type OxideRegistrationEnv,
  type PendingRegistrationRecord,
  type RegistrationDepositReader,
} from "@obsidion/front-core"

import {
  MobileRegistrationUnsupportedError,
  startMobileRegistration,
} from "../../src/onboarding/mobileRegistrationGate"
import {
  freshPendingRegistrationStore,
  resetPendingRegistrationStore,
  REG_L2_ADDRESS,
} from "../helpers/pendingRegistration"

const OXIDE_ACCOUNT = "0x00000000000000000000000000000000000000aa" as Address
const OTHER_ACCOUNT = "0x00000000000000000000000000000000000000bb" as Address
const SIPA_ADDRESS = "0x00000000000000000000000000000000000000cc" as Address
const FEE_TOKEN = "0x00000000000000000000000000000000000000dd" as Address
const METADATA_REGISTRY = "0x00000000000000000000000000000000000000ee" as Address
const NAME_HASH = `0x${"ab".repeat(32)}` as Hex

const ENV: OxideRegistrationEnv = {
  registry: "0x0000000000000000000000000000000000000001" as Address,
  factory: "0x0000000000000000000000000000000000000002" as Address,
  entryPoint: "0x0000000000000000000000000000000000000003" as Address,
  ensDomain: "oxidestaging.eth",
  resolver: "0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871" as Address,
  rollupVersion: 3n,
  l1ChainId: 11155111,
  feeToken: FEE_TOKEN,
  namePortalRecipient: `0x${"00".repeat(32)}`,
}

/** Chain reads as built with the wallet locked: public RPC, no secret. */
function makeL1(owner: Address = zeroAddress) {
  return {
    predictAccountAddress: vi.fn(async () => OXIDE_ACCOUNT),
    readUserAddress: vi.fn(async () => owner),
    readNameOf: vi.fn(async () => `0x${"00".repeat(32)}` as Hex),
    readAccountMetadataRegistry: vi.fn(async () => METADATA_REGISTRY),
    readUserRecord: vi.fn(async () => ({
      l2Address: REG_L2_ADDRESS,
      rollupVersion: 3n,
      publicKey: { x: 1n, y: 2n },
      resolverOperator: ENV.resolverOperator,
    })),
  }
}

function makeDeposits(): RegistrationDepositReader {
  return {
    readFunding: vi.fn(async () => []),
    readBalance: vi.fn(async () => 0n),
    readSweeps: vi.fn(async () => []),
    floor: vi.fn(async () => 10n),
  }
}

/** A pending registration record in the deposit-gated shape the session persists. */
function registrationRecord(
  over: Partial<PendingRegistrationRecord> = {},
): Omit<PendingRegistrationRecord, "account"> {
  return {
    tag: "alice",
    nameHash: NAME_HASH,
    l2Address: REG_L2_ADDRESS,
    l1ChainId: 11155111,
    sipaAddress: SIPA_ADDRESS,
    beneficiaryId: 1,
    depositToken: FEE_TOKEN,
    broadcast: true,
    phase: "awaiting_deposit",
    retries: 0,
    startTime: Date.now(),
    ...over,
  }
}

beforeEach(() => {
  resetPendingRegistrationStore()
})

describe("mobile register path", () => {
  it("fails fast with the explicit unsupported error (no half-driven session)", () => {
    expect(() => startMobileRegistration()).toThrow(MobileRegistrationUnsupportedError)
    expect(() => startMobileRegistration()).toThrow(/registration-by-deposit/)
  })
})

describe("mobile resume tick", () => {
  it("reads the chain with the Keychain locked and consumes no retry budget", async () => {
    const store = freshPendingRegistrationStore()
    // Un-broadcast, so the tick reaches the re-broadcast branch and finds no sign deps.
    await store.upsert(OXIDE_ACCOUNT, {}, registrationRecord({ broadcast: false }))

    const l1 = makeL1(zeroAddress)
    const getSignDeps = vi.fn(async () => null)
    const outcome = await resumeOxideRegistration({
      env: ENV,
      l1,
      deposits: makeDeposits(),
      pendingStore: store,
      getSignDeps,
      resolveLocalTag: async () => null,
    })

    expect(outcome).toBe("pending")
    expect(l1.readUserAddress).toHaveBeenCalled()
    expect(getSignDeps).toHaveBeenCalledTimes(1)
    const record = store.get(OXIDE_ACCOUNT)
    expect(record?.retries).toBe(0)
    expect(record?.broadcast).toBe(false)
    expect(record?.phase).toBe("awaiting_deposit")
  })

  it("confirms from the chain reads alone, without loading any secret", async () => {
    const store = freshPendingRegistrationStore()
    await store.upsert(OXIDE_ACCOUNT, {}, registrationRecord())

    const l1 = makeL1(OXIDE_ACCOUNT)
    const getSignDeps = vi.fn(async () => null)
    const outcome = await resumeOxideRegistration({
      env: ENV,
      l1,
      deposits: makeDeposits(),
      pendingStore: store,
      getSignDeps,
      resolveLocalTag: async () => null,
    })

    expect(outcome).toBe("confirmed")
    expect(getSignDeps).not.toHaveBeenCalled()
    expect(store.get(OXIDE_ACCOUNT)?.phase).toBe("confirmed")
  })

  it("closes failed_taken when the name went to someone else", async () => {
    const store = freshPendingRegistrationStore()
    await store.upsert(OXIDE_ACCOUNT, {}, registrationRecord())

    const l1 = makeL1(OTHER_ACCOUNT)
    const getSignDeps = vi.fn(async () => null)
    const outcome = await resumeOxideRegistration({
      env: ENV,
      l1,
      deposits: makeDeposits(),
      pendingStore: store,
      getSignDeps,
      resolveLocalTag: async () => null,
    })

    expect(outcome).toBe("taken")
    expect(store.get(OXIDE_ACCOUNT)?.phase).toBe("failed_taken")
  })
})
