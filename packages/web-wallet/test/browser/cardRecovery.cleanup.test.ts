import { expect, it } from "vitest"
import { withCardRecoveryCleanup } from "./cardRecovery.cleanup"

it("retains the original failure while all owned resources close", async () => {
  const original = new Error("Assertion failed")
  const closed: string[] = []
  await expect(
    withCardRecoveryCleanup(() => {
      throw original
    }, [
      () => {
        closed.push("context")
        throw new Error("Context close failed")
      },
      () => {
        closed.push("server")
      },
      () => {
        closed.push("directory")
      },
      () => {
        closed.push("gateway")
      },
    ]),
  ).rejects.toBe(original)
  expect(closed).toEqual(["context", "server", "directory", "gateway"])
})

it("surfaces the first cleanup failure after every later cleanup runs", async () => {
  const original = new Error("Context close failed")
  let removed = false
  await expect(
    withCardRecoveryCleanup(
      () => "completed",
      [
        () => {
          throw original
        },
        () => {
          throw new Error("Server close failed")
        },
        () => {
          removed = true
        },
      ],
    ),
  ).rejects.toBe(original)
  expect(removed).toBe(true)
})

it("returns the operation result after successful cleanup", async () => {
  let closed = false
  expect(
    await withCardRecoveryCleanup(
      () => "completed",
      [
        () => {
          closed = true
        },
      ],
    ),
  ).toBe("completed")
  expect(closed).toBe(true)
})
