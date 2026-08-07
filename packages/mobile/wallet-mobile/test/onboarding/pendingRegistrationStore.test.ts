/** The provider seam every registration read goes through. */
import { beforeEach, describe, expect, it } from "vitest"

import {
  pendingRegistrationStore,
  providePendingRegistrationAdapter,
} from "../../src/onboarding/pendingRegistrationStore"
import { InMemoryStorage } from "../helpers/InMemoryStorage"
import {
  freshPendingRegistrationStore,
  registrationFallback,
  resetPendingRegistrationStore,
  REG_ACCOUNT,
} from "../helpers/pendingRegistration"

beforeEach(() => {
  resetPendingRegistrationStore()
})

describe("pendingRegistrationStore", () => {
  it("constructs once and returns the same instance thereafter", () => {
    providePendingRegistrationAdapter(new InMemoryStorage())
    expect(pendingRegistrationStore()).toBe(pendingRegistrationStore())
  })

  it("is callable before any other consumer has touched the store", () => {
    providePendingRegistrationAdapter(new InMemoryStorage())
    expect(pendingRegistrationStore().current()).toBeNull()
  })

  it("keeps the first adapter across a same-class re-registration (Fast Refresh re-evaluates the root)", async () => {
    const first = new InMemoryStorage()
    providePendingRegistrationAdapter(first)
    await pendingRegistrationStore().upsert(REG_ACCOUNT, {}, registrationFallback())
    providePendingRegistrationAdapter(new InMemoryStorage())
    // Still the first backing store — a swap would silently fork state between consumers.
    expect(pendingRegistrationStore().current()?.tag).toBe("alice")
  })

  it("throws on a different adapter class — that WOULD fork the backing store", () => {
    providePendingRegistrationAdapter(new InMemoryStorage())
    class OtherStorage extends InMemoryStorage {}
    expect(() => providePendingRegistrationAdapter(new OtherStorage())).toThrow()
  })

  it("fails loud, not empty, when no adapter was ever provided", () => {
    expect(() => pendingRegistrationStore()).toThrow(/no adapter registered/)
  })

  it("surfaces a persisted record after load — an unhydrated store reads as empty", async () => {
    const backing = new InMemoryStorage()
    providePendingRegistrationAdapter(backing)
    await pendingRegistrationStore().upsert(REG_ACCOUNT, {}, registrationFallback())
    // A fresh singleton over the same adapter starts empty until load() hydrates it.
    resetPendingRegistrationStore()
    providePendingRegistrationAdapter(backing)
    const rehydrated = pendingRegistrationStore()
    expect(rehydrated.current()).toBeNull()
    await rehydrated.load()
    expect(rehydrated.current()?.tag).toBe("alice")
  })
})
