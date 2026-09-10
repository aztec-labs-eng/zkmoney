/**
 * The demo, in one command:
 *
 *     pnpm e2e
 *
 * It drives a DKIM-signed invoice all the way to a payout proof and reports what each step did.
 * See README.md beside this file for what a human has to do by hand and what each step proves.
 *
 * It is a test rather than a script so that `pnpm e2e` needs no runner this package does not
 * already have, and so that a step whose outcome stops matching its pin fails something. What it
 * asserts is only that: every step did what the README says it does today. The transcript is the
 * output that matters.
 */

import { afterAll, describe, expect, it } from "vitest"

import type { ProvingPort } from "../../src/prove/tree/port"
import { createNodePort } from "../tree/nodePort"
import { runChain, type ChainOptions } from "./chain.ts"
import {
  attachedMessage,
  printedAndAttachedMessage,
  printedMessage,
  suppliedMessage,
  attachedPdfMessage,
  type DemoMessage,
} from "./message.ts"
import type { Run } from "./report.ts"

const MINUTES = 60_000
const flag = (name: string, fallback: boolean): boolean => {
  const value = process.env[name]?.trim()
  return value === undefined || value === "" ? fallback : value !== "0" && value !== "false"
}

/** A message a human exported wins over the fixtures: it is the only one nobody here wrote. */
const shapes = (): DemoMessage[] => {
  const supplied = process.env.E2E_EML?.trim()
  if (supplied) return [suppliedMessage(supplied)]
  // A real PDF, in the attached shape under the harness key: a producer's document, our signature.
  const pdf = process.env.E2E_PDF?.trim()
  if (pdf) return [attachedPdfMessage(pdf)]
  const wanted = process.env.E2E_SHAPE?.trim() ?? "both"
  if (wanted === "attached") return [attachedMessage()]
  if (wanted === "printed") return [printedMessage()]
  // Not in `both`: it exists to be measured against the monolithic circuit, which is the only
  // reader that needs a text part cut on a signed boundary.
  if (wanted === "printed-and-attached") return [printedAndAttachedMessage()]
  return [attachedMessage(), printedMessage()]
}

let port: ProvingPort | null = null

afterAll(async () => {
  await port?.dispose()
})

describe("the demo chain", () => {
  const prove = flag("E2E_PROVE", true)

  it(
    "runs every step it can, and names the ones it cannot",
    async () => {
      const options: ChainOptions = {
        prove,
        port: prove ? (port = await createNodePort()) : null,
        now: Math.floor(Date.now() / 1000),
      }

      const runs: Run[] = []
      for (const message of shapes()) runs.push(await runChain(message, options))

      console.log(`\n${"=".repeat(96)}\n WHAT RAN, AND WHAT DID NOT\n${"=".repeat(96)}`)
      for (const run of runs) {
        const cells = run.steps.map((s) => `${s.n} ${s.outcome.padEnd(4)}`).join(" ")
        console.log(`  ${run.shape.split(":")[0]!.padEnd(10)} ${cells}`)
      }

      const broken = runs.flatMap((run) => run.broken)
      for (const step of broken) {
        console.log(
          `\n  step ${step.n} "${step.title}" is ${step.outcome}, pinned ${step.expected}`,
        )
        console.log(`    ${step.detail}`)
      }
      expect(broken.map((s) => `${s.n} ${s.title}: ${s.outcome} (pinned ${s.expected})`)).toEqual(
        [],
      )
    },
    90 * MINUTES,
  )
})
