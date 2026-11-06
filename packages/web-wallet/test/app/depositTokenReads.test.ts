// @vitest-environment node
/** The accepted tokens: a failure retries, a late reader reads the table again, intents stay apart. */
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { demanding, type Resource } from "@obsidion/front-core"
import {
  DEPLOYMENT_TABLE_TTL_MS,
  DEPOSIT_TOKENS_RETRY_MS,
  depositTokenReads,
} from "../../src/app/pageChain"
import type { DepositTokens } from "../../src/features/sipa/loadDepositFacts"
import type { PageFacts } from "../../src/session/pageChain"
import { ROW_DAI, ROW_USDC, singleToken } from "../support/depositTokens"

const DAI = singleToken(ROW_DAI, "DAI")
const USDC = singleToken(ROW_USDC, "USDC", 6)

function tokenReads() {
  const calls: string[] = []
  const answers: Record<string, DepositTokens | Error | Promise<DepositTokens>> = {
    deposit: DAI,
    registration: USDC,
  }
  const tokens = depositTokenReads({} as PageFacts, async (intent) => {
    calls.push(intent)
    const answer = answers[intent]!
    if (answer instanceof Error) throw answer
    return answer
  })
  return { calls, answers, tokens }
}

/** A screen showing the tokens: subscribing demands the read. */
const show = (read: Resource<DepositTokens>) => demanding(read).subscribe(() => {})
const flush = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it("reports a failed read as failed, not as no tokens, and lists them once Retry reads them", async () => {
  const { answers, tokens } = tokenReads()
  answers.deposit = new Error("rpc down")
  const read = tokens("deposit")
  const off = show(read)
  await flush()
  expect(read.get().status).toBe("failed")

  answers.deposit = DAI
  read.retry()
  await flush()
  expect(read.get()).toEqual({ status: "ready", value: DAI })
  off()
})

it("retries a failure on its backoff, also after the screen closes", async () => {
  const { calls, answers, tokens } = tokenReads()
  answers.deposit = new Error("rpc down")
  const read = tokens("deposit")
  show(read)()
  await flush()
  expect(read.get().status).toBe("failed")

  answers.deposit = DAI
  await vi.advanceTimersByTimeAsync(DEPOSIT_TOKENS_RETRY_MS)
  expect(calls).toEqual(["deposit", "deposit"])
  expect(read.get()).toEqual({ status: "ready", value: DAI })
})

it("reads the table again for a screen that opens after its reuse window", async () => {
  const { calls, answers, tokens } = tokenReads()
  const read = tokens("deposit")
  show(read)()
  await flush()
  show(read)()
  await flush()
  expect(calls).toEqual(["deposit"])

  answers.deposit = USDC
  await vi.advanceTimersByTimeAsync(DEPLOYMENT_TABLE_TTL_MS)
  const off = show(read)
  await flush()
  expect(calls).toEqual(["deposit", "deposit"])
  expect(read.get()).toEqual({ status: "ready", value: USDC })
  off()
})

it("keeps each intent's tokens apart: another intent waits for its own read", async () => {
  const { answers, tokens } = tokenReads()
  let land!: (tokens: DepositTokens) => void
  answers.registration = new Promise((resolve) => (land = resolve))
  const offDeposit = show(tokens("deposit"))
  const offRegistration = show(tokens("registration"))
  await flush()
  expect(tokens("deposit").get()).toEqual({ status: "ready", value: DAI })
  expect(tokens("registration").get()).toEqual({ status: "pending" })

  land(USDC)
  await flush()
  expect(tokens("registration").get()).toEqual({ status: "ready", value: USDC })
  offDeposit()
  offRegistration()
})
