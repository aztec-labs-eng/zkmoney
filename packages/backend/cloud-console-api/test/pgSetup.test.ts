import { execFileSync } from "node:child_process"
import pg from "pg"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("node:child_process", () => ({ execFileSync: vi.fn(), execFile: vi.fn() }))
vi.mock("pg", () => ({ default: { Pool: vi.fn() } }))

const fixtureId = "a".repeat(64)
const docker = vi.mocked(execFileSync)

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
})

describe("Postgres fixture ownership", () => {
  it("preserves a preexisting container and refuses clearly", async () => {
    docker.mockReturnValue(Buffer.from("existing-container"))
    const { setup, teardown } = await import("./pg/setup.js")
    await expect(setup()).rejects.toThrow("Refusing to replace existing cloud-console-test-db")
    await teardown()
    expect(docker).toHaveBeenCalledTimes(1)
    expect(docker.mock.calls[0][1]?.[0]).toBe("ps")
  })

  it("removes only its created container when startup fails", async () => {
    docker.mockImplementation((_file, args) => {
      if (args?.[0] === "create") return Buffer.from(fixtureId)
      if (args?.[0] === "start") throw new Error("port unavailable")
      return Buffer.from("")
    })
    const { setup, teardown } = await import("./pg/setup.js")
    await expect(setup()).rejects.toThrow("Postgres setup failed")
    await teardown()
    expect(
      docker.mock.calls.filter((call) => call[1]?.[0] === "rm").map((call) => call[1]),
    ).toEqual([["rm", "-f", fixtureId]])
  })

  it("closes the pool and removes its fixture when database initialization fails", async () => {
    docker.mockImplementation((_file, args) => Buffer.from(args?.[0] === "create" ? fixtureId : ""))
    const query = vi
      .fn()
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error("database initialization failed"))
    const end = vi.fn().mockResolvedValue(undefined)
    vi.mocked(pg.Pool).mockImplementation(() => ({ query, end } as unknown as pg.Pool))
    const { setup } = await import("./pg/setup.js")
    await expect(setup()).rejects.toThrow("Postgres setup failed")
    expect(end).toHaveBeenCalledOnce()
    expect(
      docker.mock.calls.filter((call) => call[1]?.[0] === "rm").map((call) => call[1]),
    ).toEqual([["rm", "-f", fixtureId]])
  })
})
