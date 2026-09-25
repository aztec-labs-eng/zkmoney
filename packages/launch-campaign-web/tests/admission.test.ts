import { afterEach, describe, expect, it, vi } from "vitest"
import { fetchAdmission, nextAdmissionRefreshMs } from "../src/admission"
import { postRewardAction } from "../src/rewards"

afterEach(() => vi.unstubAllGlobals())

const respond = (body: unknown, status = 200) =>
  vi.stubGlobal("fetch", async () => Response.json(body, { status }))

describe("fetchAdmission", () => {
  it("parses a queued position and the reserved-friend count", async () => {
    respond({ status: "queued", queuePosition: 42, friendsReserved: 2 })
    await expect(fetchAdmission()).resolves.toEqual({
      status: "queued",
      queuePosition: 42,
      friendsReserved: 2,
    })
    // A backend that predates the count reads as no friends yet, never as a malformed answer.
    respond({ status: "queued", queuePosition: 42 })
    await expect(fetchAdmission()).resolves.toEqual({
      status: "queued",
      queuePosition: 42,
      friendsReserved: 0,
    })
  })

  it("parses a grant, never mistaking it for a missing position", async () => {
    respond({ status: "granted", queuePosition: null, friendsReserved: 3 })
    await expect(fetchAdmission()).resolves.toEqual({
      status: "granted",
      queuePosition: null,
      friendsReserved: 3,
    })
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

describe("postRewardAction", () => {
  it("posts the action and resolves only for a successful response", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal("fetch", fetchMock)

    await expect(postRewardAction("share-tag-on-x")).resolves.toBeUndefined()
    expect(fetchMock).toHaveBeenCalledWith("/launch/api/actions/share-tag-on-x", { method: "POST" })
  })

  it("rejects a failed response so the mutation does not invalidate admission", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 500 }))

    await expect(postRewardAction("share-tag-on-x")).rejects.toThrow("reward action failed: 500")
  })
})
