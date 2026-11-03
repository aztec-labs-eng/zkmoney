/** How the e2e specs wait for a flow's outcome while watching for the error dialog. */
import { describe, expect, it } from "vitest"
import type { Page } from "@playwright/test"
import { raceErrorModal } from "../../e2e/support/browser"

interface FakeLocator {
  matches(): boolean
  or(other: FakeLocator): FakeLocator
  first(): FakeLocator
  isVisible(): Promise<boolean>
  innerText(): Promise<string>
  waitFor(options: { timeout: number }): Promise<void>
}

/** A locator over what the page shows, whose waits stay in `waiting` until they settle. */
function fakeLocator(
  matches: () => boolean,
  waiting: Set<() => void>,
  text: () => string,
): FakeLocator {
  const self: FakeLocator = {
    matches,
    or: (other: FakeLocator) => fakeLocator(() => matches() || other.matches(), waiting, text),
    first: () => self,
    isVisible: async () => matches(),
    innerText: async () => text(),
    waitFor: ({ timeout }: { timeout: number }) =>
      new Promise<void>((resolve, reject) => {
        const settle = () => {
          clearTimeout(timer)
          waiting.delete(check)
        }
        const check = () => {
          if (!matches()) return
          settle()
          resolve()
        }
        const timer = setTimeout(() => {
          settle()
          reject(new Error("timeout"))
        }, timeout)
        waiting.add(check)
        check()
      }),
  }
  return self
}

/**
 * A page whose shown text and roles the test sets. `running` counts the waits still pending: each
 * one is a Playwright call that still polls the page and still runs its locator handlers.
 */
function fakePage() {
  const shown = new Set<string>()
  const waiting = new Set<() => void>()
  const text = () => [...shown].join(" ")
  const on = (thing: string) => fakeLocator(() => shown.has(thing), waiting, text)
  const page = {
    getByText: on,
    getByRole: on,
    locator: () => fakeLocator(() => true, waiting, text),
  } as unknown as Page
  const show = (thing: string) => {
    shown.add(thing)
    for (const check of [...waiting]) check()
  }
  return { page, show, running: () => waiting.size }
}

describe("raceErrorModal", () => {
  it("returns on the success text with no wait left running", async () => {
    const { page, show, running } = fakePage()
    const outcome = raceErrorModal(page, "Date created", 1_000)
    show("Date created")
    await outcome
    expect(running()).toBe(0)
  })

  it("fails on the error dialog with no wait left running", async () => {
    const { page, show, running } = fakePage()
    const outcome = raceErrorModal(page, "Date created", 1_000)
    show("alertdialog")
    await expect(outcome).rejects.toThrow(/"Date created"/)
    expect(running()).toBe(0)
  })
})
