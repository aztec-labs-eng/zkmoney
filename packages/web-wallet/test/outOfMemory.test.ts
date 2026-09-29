import { describe, expect, it } from "vitest"
import { isOutOfMemory } from "../src/errors/outOfMemory"

const oom = () => Object.assign(new Error("Out of memory"), { name: "RangeError" })

describe("isOutOfMemory", () => {
  it("matches Safari's RangeError", () => {
    expect(isOutOfMemory(oom())).toBe(true)
  })

  it("matches nested aggregates whose failures are all out of memory", () => {
    const report147 = new AggregateError([
      new AggregateError([oom(), oom(), oom()]),
      new AggregateError([oom(), oom(), oom(), oom()]),
    ])
    expect(isOutOfMemory(report147)).toBe(true)
  })

  it.each([
    ["another error", new Error("boot failed")],
    ["an aggregate with another failure", new AggregateError([oom(), new Error("boot failed")])],
    ["an empty aggregate", new AggregateError([], "Out of memory")],
    ["a string", "Out of memory"],
  ])("does not match %s", (_, error) => {
    expect(isOutOfMemory(error)).toBe(false)
  })
})
