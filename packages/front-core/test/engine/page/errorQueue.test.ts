/** How the page's error queue keeps the failure on screen and the ones waiting behind it. */
import { describe, expect, it } from "vitest"
import { errorQueue, errorQueueTransition } from "../../../src/engine/page/errorQueue"

describe("the page's error queue", () => {
  it("keeps the failure on screen and three waiting, and drops a fifth", () => {
    const queue = errorQueue<number>()
    for (const failure of [1, 2, 3, 4, 5]) queue.raise(failure)
    expect(queue.shown.get()).toEqual([1, 2, 3, 4])
  })

  it("shows the next failure once the one on screen is dismissed, and takes a new one behind it", () => {
    const queue = errorQueue<number>()
    for (const failure of [1, 2, 3, 4]) queue.raise(failure)
    queue.dismiss()
    queue.raise(5)
    expect(queue.shown.get()).toEqual([2, 3, 4, 5])
  })

  it("ignores a dismiss with nothing on screen", () => {
    expect(errorQueueTransition<number>([], { type: "dismissed" })).toBeUndefined()
  })
})
