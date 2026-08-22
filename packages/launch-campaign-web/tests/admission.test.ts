import { afterEach, describe, expect, it, vi } from "vitest"
import { fetchAdmission, nextAdmissionRefreshMs } from "../src/admission"

afterEach(() => vi.unstubAllGlobals())

const respond = (body: unknown, status = 200) =>
  vi.stubGlobal("fetch", async () => Response.json(body, { status }))

describe("fetchAdmission", () => {
  it("parses a queued position", async () => {
    respond({ status: "queued", queuePosition: 42 })
    await expect(fetchAdmission()).resolves.toEqual({ status: "queued", queuePosition: 42 })
  })

  it("parses a grant, never mistaking it for a missing position", async () => {
    respond({ status: "granted", queuePosition: null })
    await expect(fetchAdmission()).resolves.toEqual({ status: "granted", queuePosition: null })
  })

  it("rejects bodies outside the queued/granted contract", async () => {
    for (const body of [
      { queuePosition: 3 },
      { status: "queued", queuePosition: null },
      { status: "pending" },
      null,
    ]) {
      respond(body)
      await expect(fetchAdmission()).resolves.toBeNull()
    }
  })

  it("returns null when signed out or the backend is unreachable", async () => {
    respond({ statusCode: 401, statusMessage: "Unauthorized" }, 401)
    await expect(fetchAdmission()).resolves.toBeNull()
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch")
    })
    await expect(fetchAdmission()).resolves.toBeNull()
  })
})

describe("nextAdmissionRefreshMs", () => {
  it("jitters foreground refreshes between five and ten minutes", () => {
    expect(nextAdmissionRefreshMs(() => 0)).toBe(5 * 60_000)
    expect(nextAdmissionRefreshMs(() => 0.5)).toBe(7.5 * 60_000)
    expect(nextAdmissionRefreshMs(() => 0.999_999)).toBeLessThan(10 * 60_000)
  })
})
