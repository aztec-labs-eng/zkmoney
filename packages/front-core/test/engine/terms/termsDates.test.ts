import { afterEach, describe, expect, it, vi } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import { queries } from "../../../src/engine/runtime/query"
import { memoryStore } from "../../../src/engine/store/store"
import { termsDates, zkmoneyTermsDates } from "../../../src/engine/terms/termsDates"

const URL = "https://api.zk.test/v1/terms"
const signal = new AbortController().signal

const answering =
  (body: unknown, status = 200): typeof fetch =>
  (input) =>
    Promise.resolve(
      String(input) === URL ? Response.json(body, { status }) : new Response("", { status: 404 }),
    )

describe("zkmoneyTermsDates", () => {
  it("keeps each page's date and drops an entry that is no date", async () => {
    const pages = {
      "https://across.to/terms-of-service": "2026-10-21",
      "https://morpho.org/terms-of-use": "September 11, 2026",
      "https://docs.sky.money/terms": 20260901,
    }
    expect(await zkmoneyTermsDates(URL, answering({ pages }))(signal)).toEqual({
      "https://across.to/terms-of-service": "2026-10-21",
    })
  })

  it("reads no dates, and asks nothing, without a URL", async () => {
    expect(await zkmoneyTermsDates(undefined, answering({}, 500))(signal)).toEqual({})
  })

  it.each([
    ["an error status", { pages: {} }, 503],
    ["an answer with no pages", { dates: {} }, 200],
  ])("fails as terms.unavailable on %s", async (_name, body, status) => {
    await expect(zkmoneyTermsDates(URL, answering(body, status))(signal)).rejects.toMatchObject({
      code: "terms.unavailable",
    })
  })
})

describe("termsDates", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("fails a read zkmoney-api never answers after 8 seconds, so a move that waits on it goes on", async () => {
    vi.useFakeTimers()
    const query = queries({
      pace: createPace(),
      visible: memoryStore(true).readonly,
      now: Date.now,
    })
    const read = termsDates(query, () => new Promise(() => {})).read()
    const failed = expect(read).rejects.toMatchObject({ code: "timeout" })
    await vi.advanceTimersByTimeAsync(8_000)
    await failed
  })
})
