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
import { homeScreen } from "../support/wallet"

/**
 * "Use this tab" moves the running wallet between tabs the way closing a tab would: the old tab's
 * proof is abandoned, not awaited, and the tab that takes over settles what the old one left. A
 * link already sent is tracked to its end there; one still proving ends as failed.
 *
 * Both tabs share one browser context, so one origin's storage, which each opens only while it is
 * the active tab. Only the first tab holds the virtual authenticator, so every signing flow runs
 * there; the second opens from the cached key.
 */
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
/** The app shell on any route: a tab that takes over mounts on the route it was left on. */
const shell = (page: Page) => page.getByRole("navigation", { name: "Primary navigation" })

/** The operations in `page`'s wallet database, which only the active tab has open. */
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

/** The link-creation operation not in `before`, once `ready` holds for it. */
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
      // A sent link is mined within moments on the local network, so `sent` is read often.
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
  await page.getByRole("button", { name: "Create payment link" }).click()
  await page.getByLabel("Amount", { exact: true }).fill("5")
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByTestId("paylink-create")).toBeEnabled({ timeout: 180_000 })
  await page.getByTestId("paylink-create").click()
}

/** `next` takes over from `previous`, which reloads into the inactive screen without a prompt. */
async function takeOver(next: Page, previous: Page) {
  await expect(next.getByText(INACTIVE)).toBeVisible({ timeout: 60_000 })
  // The displaced tab reloads once its store closes, or after a short grace; it does not wait for
  // a proof in flight.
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

  // A link whose transaction is on its way: the tab that takes over tracks it to its end.
  let before = await operations(page)
  await startLink(page)
  const sent = await newLinkOperation(page, before, (op) => op.state === "sent")
  await takeOver(second, page)
  await expect
    .poll(async () => (await operation(second, sent.operationId))?.state, { timeout: 300_000 })
    .toBe("settled")

  // Back to the first tab, where the passkey is, for a link that is still proving when the second
  // tab takes over again.
  await takeOver(page, second)
  before = await operations(page)
  await startLink(page)
  const proving = await newLinkOperation(
    page,
    before,
    (op) => op.state === "local" && op.provingStartedAt !== undefined,
  )
  await takeOver(second, page)
  // The new tab's sweep ends it as interrupted, unless the old tab's aborted proof failed it first.
  await expect
    .poll(async () => (await operation(second, proving.operationId))?.state, { timeout: 60_000 })
    .toBe("failed")
  const ended = await operation(second, proving.operationId)
  const endedByTakeover = ended?.cause === "interrupted" || ended?.error !== undefined
  expect(endedByTakeover, JSON.stringify(ended)).toBe(true)

  expect(prompts, "a displaced tab reloads without a leave prompt").toEqual([])
})
