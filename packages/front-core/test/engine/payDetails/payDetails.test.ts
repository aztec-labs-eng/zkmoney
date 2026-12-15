import { describe, expect, it } from "vitest"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import {
  createPayDetails,
  payDetailsTransition,
  type PayDetailsRecord,
} from "../../../src/engine/payDetails/payDetails"
import type { PayMethod } from "../../../src/core/payDetails/payDetailsCodec"

const venmo: PayMethod = { id: 1, kind: "app", app: "venmo", handle: "joe" }
const revolut: PayMethod = { id: 2, kind: "app", app: "revolut", handle: "joe" }

describe("payDetailsTransition", () => {
  const saved: PayDetailsRecord = { version: 3, lastId: 2, methods: [venmo], operationId: "op-3" }

  it("lets only a newer version replace the record", () => {
    for (const version of [2, 3])
      expect(
        payDetailsTransition(saved, { type: "found", version, lastId: 2, methods: [revolut] }),
      ).toBeUndefined()
    expect(
      payDetailsTransition(saved, { type: "found", version: 4, lastId: 2, methods: [revolut] }),
    ).toEqual({ version: 4, lastId: 2, methods: [revolut] })
  })

  it("hides a way on this device and keeps it hidden through a newer version", () => {
    const hidden = payDetailsTransition(saved, { type: "shown", id: 1, on: false })
    expect(hidden).toEqual({ ...saved, hidden: [1] })
    expect(payDetailsTransition(hidden, { type: "shown", id: 1, on: false })).toBeUndefined()
    expect(
      payDetailsTransition(hidden, { type: "found", version: 4, lastId: 2, methods: [venmo] }),
    ).toEqual({ version: 4, lastId: 2, methods: [venmo], hidden: [1] })
    expect(payDetailsTransition(hidden, { type: "shown", id: 1, on: true })).toEqual({
      ...saved,
      hidden: [],
    })
    expect(payDetailsTransition(undefined, { type: "shown", id: 1, on: false })).toBeUndefined()
  })
})

describe("createPayDetails", () => {
  it("keeps the newest version across a reopen and ignores an older read of the chain", async () => {
    const backend = memoryBackend()
    const first = createPayDetails({ db: openDatabase(backend) })
    await first.ready
    const event = { version: 2, lastId: 2, methods: [venmo], operationId: "op-2" }
    expect(await first.apply({ type: "saved", ...event })).toBe(true)
    expect(await first.apply({ type: "found", version: 1, lastId: 2, methods: [revolut] })).toBe(
      false,
    )
    const reopened = createPayDetails({ db: openDatabase(backend) })
    await reopened.ready
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(reopened.view.get().records).toEqual([event])
  })
})
