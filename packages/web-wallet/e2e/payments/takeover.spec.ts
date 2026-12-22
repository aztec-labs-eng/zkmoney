import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "../support/test"
import {
  addVirtualAuthenticator,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  readWalletKey,
} from "../support/browser"
import { fundWalletBalance } from "../support/l1"
import { onboard } from "../support/onboarding"
import { homeScreen, openCreatePaymentLink } from "../support/wallet"

const FUND_AMOUNT = 100n * 10n ** 18n
const INACTIVE = "zk.money is open in another tab"

type Operation = {
  operationId: string
  flow: string
  state: string
  provingStartedAt?: number
  cause?: string
  error?: string
}

const home = (page: Page) => homeScreen(page)
const shell = (page: Page) => page.getByRole("navigation", { name: "Primary navigation" })

async function operations(page: Page): Promise<Operation[]> {
  await readWalletKey(page, "obsidion.@obsidion/operations")
  return page.evaluate(async () => {
    const store = (
      window as unknown as {
        __zkmWalletStorage: { keys(): Promise<string[]>; read(k: string): Promise<string | null> }
      }
    ).__zkmWalletStorage
    const keys = (await store.keys()).filter((k) => /\.acct\/operations\/[^/]+$/.test(k))
    return Promise.all(keys.map(async (k) => JSON.parse((await store.read(k)) ?? "null")))
  })
}

async function newLinkOperation(
  page: Page,
  before: Operation[],
  ready: (op: Operation) => boolean,
): Promise<Operation> {
  const known = new Set(before.map((op) => op.operationId))
  let found: Operation | undefined
  await expect
    .poll(
      async () => {
        found = (await operations(page)).find(
          (op) => op.flow === "paylink-create" && !known.has(op.operationId) && ready(op),
        )
        return !!found
      },
      { timeout: 300_000, intervals: [50] },
    )
    .toBe(true)
  return found!
}

async function operation(page: Page, operationId: string): Promise<Operation | undefined> {
  return (await operations(page)).find((op) => op.operationId === operationId)
}

async function startLink(page: Page) {
  await page.goto("/")
  await expect(home(page)).toBeVisible({ timeout: 180_000 })
  await openCreatePaymentLink(page)
  await page.getByLabel("Amount", { exact: true }).fill("5")
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Review" }).click()
  await expect(page.getByTestId("paylink-create")).toBeEnabled({ timeout: 180_000 })
  await page.getByTestId("paylink-create").click()
}

async function takeOver(next: Page, previous: Page) {
  await expect(next.getByText(INACTIVE)).toBeVisible({ timeout: 60_000 })
  const reloaded = previous.waitForEvent("load", { timeout: 30_000 })
  await next.getByRole("button", { name: "Use this tab" }).click()
  await reloaded
  await expect(previous.getByText(INACTIVE)).toBeVisible({ timeout: 60_000 })
  await expect(shell(next)).toBeVisible({ timeout: 180_000 })
}

test("takeover: a sent link settles in the new tab, a proving one ends as failed", async ({
  context,
  page,
}) => {
  test.setTimeout(2 * FLOW_TIMEOUT)
  const prompts: string[] = []
  const recordPrompts = (tab: Page) =>
    tab.on("dialog", (dialog) => {
      prompts.push(dialog.type())
      void dialog.dismiss()
    })
  recordPrompts(page)
  forwardBrowserProblems(page, "first tab")
  await addVirtualAuthenticator(context, page)
  const address = await onboard(page, suiteHandle("tk"), FLOW_TIMEOUT)
  await fundWalletBalance(page, address, FUND_AMOUNT)

  const second = await context.newPage()
  forwardBrowserProblems(second, "second tab")
  recordPrompts(second)
  await second.goto("/")
  await expect(second.getByText(INACTIVE)).toBeVisible({ timeout: 60_000 })

  let before = await operations(page)
  await startLink(page)
  const sent = await newLinkOperation(page, before, (op) => op.state === "sent")
  await takeOver(second, page)
  await expect
    .poll(async () => (await operation(second, sent.operationId))?.state, { timeout: 300_000 })
    .toBe("settled")

  await takeOver(page, second)
  before = await operations(page)
  await startLink(page)
  const proving = await newLinkOperation(
    page,
    before,
    (op) => op.state === "local" && op.provingStartedAt !== undefined,
  )
  await takeOver(second, page)
  await expect
    .poll(async () => (await operation(second, proving.operationId))?.state, { timeout: 60_000 })
    .toBe("failed")
  const ended = await operation(second, proving.operationId)
  const endedByTakeover = ended?.cause === "interrupted" || ended?.error !== undefined
  expect(endedByTakeover, JSON.stringify(ended)).toBe(true)

  expect(prompts, "a displaced tab reloads without a leave prompt").toEqual([])
})
