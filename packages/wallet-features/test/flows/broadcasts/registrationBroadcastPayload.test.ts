// What the registration broadcast refuses to publish before it asks for the wallet's keys.
import { describe, expect, it } from "vitest"
import { BroadcastDeferred, type PendingRegistrationRecord } from "@obsidion/front-core/headless"
import {
  registrationBroadcastPayload,
  type RegistrationBroadcastStores,
  type RegistrationRebuildFront,
} from "../../../src/flows/broadcasts/registrationExecutor"

const record = (over: Partial<PendingRegistrationRecord> = {}) =>
  ({
    sipaAddress: "0x00000000000000000000000000000000000000c3",
    l2Address: "0x01",
    phase: "awaiting_deposit",
    broadcast: false,
    ...over,
  } as PendingRegistrationRecord)
// A locked wallet: a record that gets past the refusals waits for the unlock.
const session = {
  auth: { sessionKeys: async () => undefined },
  page: { now: () => 1_000 },
} as unknown as RegistrationBroadcastStores
const payload = (r: PendingRegistrationRecord) =>
  registrationBroadcastPayload({} as never, {} as RegistrationRebuildFront, r, session)

describe("registrationBroadcastPayload", () => {
  it.each([
    ["an ended registration", record({ phase: "confirmed" }), "registration ended"],
    [
      "a replacement whose predecessor spent the broadcast",
      record({ replaced: { sipaAddress: "0x1", refunded: false, broadcastSpent: true } }),
      "registration broadcast spent",
    ],
    ["an address a redeploy retired", record({ retiredAt: 1 }), "registration address retired"],
  ])("refuses %s", async (_name, r, message) => {
    await expect(payload(r)).rejects.toMatchObject({ code: "deposit.addressRetired", message })
  })

  it("waits for the unlock on an open, live address", async () => {
    await expect(payload(record())).rejects.toBeInstanceOf(BroadcastDeferred)
  })
})
