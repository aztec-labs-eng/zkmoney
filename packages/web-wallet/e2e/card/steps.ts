/**
 * The step times of one recording, and the recorder side of them. The recorder writes one file `<flow>.json` beside
 * the video `<flow>.webm` in the output directory; the compositor reads both (compose.ts).
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Page } from "@playwright/test"
import { flowOf } from "./sequences"

/** `<flow>.json`. Each time is in milliseconds from the start of the video. */
export interface StepTimes {
  version: 1
  flow: string
  /** The file name of the video, in the directory of this file. */
  video: string
  /** Where the flow starts in the video. The compositor leaves out the part before it: the prelude of the flow. */
  beginMs: number
  /** The viewport of the video, in CSS pixels. */
  viewport: { width: number; height: number }
  /** One entry for each step of the sequence, in sequence order. */
  steps: { id: string; startMs: number }[]
  /** Long waits that the compositor leaves out, such as the withdraw delay of a vault. */
  cuts?: { startMs: number; endMs: number }[]
}

/** The phone size of the recordings. */
export const RECORDING_VIEWPORT = { width: 402, height: 879 }

/** Where the recorder writes. Not committed. */
export const outputDir = () =>
  process.env.CARD_RECORDINGS_DIR ?? join(process.cwd(), "../../.context/card-recordings")

/**
 * The step clock of one recording. Create it as the first statement of the test: Playwright starts the video when it
 * makes the page, and the clock starts here, so each time is a little late (the time to reach the test body).
 */
export function stepClock(page: Page, flowKey: string) {
  const flow = flowOf(flowKey)
  const ids = flow.steps.map((s) => s.id)
  const startedAt = Date.now()
  let beginMs: number | undefined
  const steps: StepTimes["steps"] = []
  const cuts: NonNullable<StepTimes["cuts"]> = []

  return {
    /** Marks the end of the prelude (onboarding, funding, the steps of earlier flows) and the start of the flow. */
    begin(): void {
      if (beginMs !== undefined || steps.length > 0)
        throw new Error(`Flow "${flow.key}": begin() comes once, before the first step.`)
      beginMs = Date.now() - startedAt
    },

    /**
     * Marks the start of the step `id`. Then it waits for `effect`, the UI or service change that the step stands
     * for, so the next step starts after it. The steps must come in sequence order, each one time. With no begin()
     * before it, the first step begins the flow.
     */
    async step(id: string, effect?: () => Promise<unknown>): Promise<void> {
      const expected = ids[steps.length]
      if (id !== expected) {
        throw new Error(
          `Flow "${flow.key}": step "${id}" came where the sequence has ${
            expected ? `"${expected}"` : "no more steps"
          }.`,
        )
      }
      const now = Date.now() - startedAt
      beginMs ??= now
      steps.push({ id, startMs: now })
      if (effect) await effect()
    },

    /**
     * Waits for `work`, and marks the wait as a cut for the compositor. The video keeps `keepMs` at each end of the
     * wait, so the viewer sees it start and end.
     */
    async cut<T>(work: () => Promise<T>, keepMs = 2000): Promise<T> {
      const start = Date.now() - startedAt
      const result = await work()
      const end = Date.now() - startedAt
      if (end - start > 3 * keepMs) cuts.push({ startMs: start + keepMs, endMs: end - keepMs })
      return result
    },

    /** Closes the page, which ends the video, and writes the video and the step times. */
    async save(dir = outputDir()): Promise<StepTimes> {
      if (steps.length !== ids.length) {
        throw new Error(
          `Flow "${flow.key}": ${steps.length} of ${ids.length} steps have a time; the next is "${
            ids[steps.length]
          }".`,
        )
      }
      const video = page.video()
      if (!video) throw new Error("The page records no video. Use playwright.card.config.ts.")
      mkdirSync(dir, { recursive: true })
      await page.close()
      const file = `${flow.key}.webm`
      await video.saveAs(join(dir, file))
      const times: StepTimes = {
        version: 1,
        flow: flow.key,
        video: file,
        beginMs: beginMs ?? 0,
        viewport: RECORDING_VIEWPORT,
        steps,
        ...(cuts.length > 0 && { cuts }),
      }
      writeFileSync(join(dir, `${flow.key}.json`), `${JSON.stringify(times, null, 2)}\n`)
      return times
    },
  }
}
