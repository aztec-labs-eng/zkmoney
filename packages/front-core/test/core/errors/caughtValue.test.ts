// @vitest-environment node
import { describe, expect, it } from "vitest"
import { isOutOfMemory, nonErrorMessage } from "../../../src/core/errors/caughtValue"

const oom = () => Object.assign(new Error("Out of memory"), { name: "RangeError" })

describe("isOutOfMemory", () => {
  it.each([
    ["an error out of memory", oom(), true],
    [
      "parallel tasks that all ran out of memory",
      new AggregateError([new AggregateError([oom(), oom()]), new AggregateError([oom()])]),
      true,
    ],
    [
      "an aggregate with another failure",
      new AggregateError([oom(), new Error("boot failed")]),
      false,
    ],
    ["an empty aggregate", new AggregateError([], "Out of memory"), false],
  ])("reads %s as %s", (_, error, outOfMemory) => {
    expect(isOutOfMemory(error)).toBe(outOfMemory)
  })
})

describe("nonErrorMessage", () => {
  const unreadable = Object.defineProperty({}, "message", {
    get: () => {
      throw new Error("getter")
    },
  })
  const address = `0x${"ab".repeat(20)}`
  const twelveKeys = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, i]))

  it.each([
    [
      "a blank message beside a short one",
      { message: " ", shortMessage: "Request timed out" },
      "Request timed out",
    ],
    [
      "a message and a code",
      { code: "ACTION_REJECTED", message: "Rejected" },
      "Rejected (code ACTION_REJECTED)",
    ],
    ["a code alone", { code: -32000 }, "Error code -32000"],
    ["an array", [4001, "0xsecret"], "Non-Error object with no named keys"],
    ["an object whose message getter throws", unreadable, "Non-Error object that cannot be read"],
    [
      "an object with no message or code, by its named keys only",
      { data: "0xsecret", reason: 7, [address]: 1 },
      "Non-Error object with keys: data, reason",
    ],
    [
      "an object with more than ten keys, by its first ten",
      twelveKeys,
      "Non-Error object with keys: k0, k1, k2, k3, k4, k5, k6, k7, k8, k9",
    ],
  ])("reads %s", (_, raw, message) => {
    expect(nonErrorMessage(raw)).toBe(message)
  })
})
