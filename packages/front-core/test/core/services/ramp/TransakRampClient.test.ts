import { afterEach, describe, expect, it, vi } from "vitest"
import { createTransakRampClient } from "../../../../src/core/services/ramp"

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal("fetch", fetchMock)

afterEach(() => fetchMock.mockReset())

const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

describe("createTransakRampClient", () => {
  const client = createTransakRampClient("/svc/ramp")

  it("opens a session through a POST, the only method the proxy allows", async () => {
    fetchMock.mockResolvedValue(respond(200, { widgetUrl: "https://widget" }))

    expect(await client.openSession()).toBe("https://widget")
    expect(fetchMock.mock.calls[0]![0]).toBe("/svc/ramp/transak/session")
    expect(fetchMock.mock.calls[0]![1]!.method).toBe("POST")
  })

  it("reads an order by id", async () => {
    fetchMock.mockResolvedValue(respond(200, { status: "COMPLETED" }))

    expect(await client.readOrder("id")).toEqual({ status: "COMPLETED" })
    expect(fetchMock.mock.calls[0]![0]).toBe("/svc/ramp/transak/order")
    expect(fetchMock.mock.calls[0]![1]!.body).toBe(JSON.stringify({ orderId: "id" }))
  })

  it("throws on a refused request", async () => {
    fetchMock.mockResolvedValue(respond(503, { error: "transak not configured" }))

    await expect(client.openSession()).rejects.toThrow("Ramp API /session: 503")
  })
})
