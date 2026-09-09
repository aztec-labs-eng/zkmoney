/**
 * The transcript, and the pin under it.
 *
 * Every step reports one of three things and the run prints which: PASS, the step did what it
 * claims; GAP, the step ran and the chain stops there for a reason it names; SKIP, the step could
 * not run at all because something outside this repo is missing. A step that throws is a FAIL and
 * takes the run's exit code with it.
 *
 * Each step also carries what it is EXPECTED to do today. That is the part that keeps the harness
 * honest in both directions: a step that starts failing is caught, and so is a step that starts
 * passing while the README still calls it a gap. The pin is a claim about the repo, so moving one
 * means editing the README paragraph beside it.
 */

export type Outcome = "PASS" | "GAP" | "SKIP" | "FAIL"

/** What a step is pinned to do. `ANY` is for a message the harness did not build, so nothing about
 *  it is known in advance. */
export type Pin = Outcome | "ANY"

export interface StepReport {
  n: number
  title: string
  outcome: Outcome
  /** One line. What the step found, or why it did not. */
  detail: string
  expected: Pin
  ms: number
}

const RULE = "=".repeat(96)

export class Run {
  readonly steps: StepReport[] = []
  private n = 0

  constructor(readonly label: string, readonly shape: string) {
    console.log(`\n${RULE}\n ${label}\n shape: ${shape}\n${RULE}`)
  }

  /** A key/value line under the current step. Values are printed, never interpreted. */
  say(key: string, value: string): void {
    console.log(`  ${key.padEnd(20)}${value}`)
  }

  note(text: string): void {
    console.log(`  ${text}`)
  }

  /**
   * Run one step. The body reports its own outcome; anything thrown is a FAIL, because a harness
   * that swallows an exception is a harness that reports a chain it did not drive.
   */
  async step<T>(
    title: string,
    expected: Pin,
    body: () => Promise<{ outcome: Outcome; detail: string; value: T }>,
  ): Promise<T | null> {
    this.n += 1
    const n = this.n
    console.log(`\nSTEP ${n}  ${title}`)
    const started = Date.now()
    try {
      const { outcome, detail, value } = await body()
      this.record({ n, title, outcome, detail, expected, ms: Date.now() - started })
      return value
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.record({ n, title, outcome: "FAIL", detail, expected, ms: Date.now() - started })
      return null
    }
  }

  /** A step that never got the chance to run, so the summary shows the whole chain either way. */
  skipped(title: string, reason: string, expected: Pin): void {
    this.n += 1
    console.log(`\nSTEP ${this.n}  ${title}`)
    this.record({ n: this.n, title, outcome: "SKIP", detail: reason, expected, ms: 0 })
  }

  private record(step: StepReport): void {
    this.steps.push(step)
    console.log(`  ${step.outcome}  ${step.detail}`)
    if (unpinned(step)) {
      console.log(`  !!    this step is pinned as ${step.expected}; the README beside it is stale`)
    }
  }

  /** Steps whose outcome is not the pinned one, plus every failure. What fails the run. */
  get broken(): StepReport[] {
    return this.steps.filter(unpinned)
  }

  summary(): void {
    console.log(`\n${"-".repeat(96)}\n SUMMARY  ${this.shape}`)
    for (const step of this.steps) {
      const dots = ".".repeat(Math.max(2, 42 - step.title.length))
      const pin =
        step.outcome === step.expected || step.expected === "ANY"
          ? ""
          : `  (pinned ${step.expected})`
      console.log(
        `  ${step.n} ${step.title} ${dots} ${step.outcome.padEnd(5)} ${step.detail}${pin}`,
      )
    }
  }
}

/** A step that did something other than what it is pinned to do. A SKIP is environmental, never
 *  a claim about the repo, so only a failure counts against a pin it did not meet. */
function unpinned(step: StepReport): boolean {
  if (step.outcome === "FAIL") return true
  if (step.expected === "ANY" || step.outcome === "SKIP") return false
  return step.outcome !== step.expected
}

export const kib = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KiB`
export const secs = (ms: number): string => `${(ms / 1000).toFixed(1)}s`
export const hex = (value: bigint): string => `0x${value.toString(16).padStart(64, "0")}`
