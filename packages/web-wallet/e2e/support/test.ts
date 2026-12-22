import { setFlagsFromString } from "node:v8"
import {
  test as base,
  type Browser,
  type BrowserContext,
  type Page,
  type TestInfo,
} from "@playwright/test"
import type { E2EWorld, StartE2EWorld } from "../../../tooling/sandbox-env/scripts/e2e-world/types"
import { bindL1Env } from "./l1"
import { routeOutside, takeUnlistedRequests } from "./outside"
import { pageState } from "./pageState"
import { fulfillFromWorld, fulfillService, serveDist } from "./worldRoute"

export { devices, expect } from "@playwright/test"
export type { ConsoleMessage, Page } from "@playwright/test"

const SNAPSHOT = process.env.E2E_WORLD_SNAPSHOT
if (SNAPSHOT) setFlagsFromString("--no-wasm-code-gc")
let walletOrigin: string | undefined
const PLACEHOLDER_ORIGIN = /^http:\/\/[a-z0-9-]+\.e2e\.invalid(?=\/|$)/

export const signalledPolls = Boolean(SNAPSHOT)
const FOREIGN_POLL_MS = 100

const WORLD_MODULE = "../../../tooling/sandbox-env/scripts/e2e-world/world"
const loadWorld = async (): Promise<StartE2EWorld> =>
  ((await import(WORLD_MODULE)) as { startE2EWorld: StartE2EWorld }).startE2EWorld

let current: E2EWorld | undefined
const routed = new WeakSet<BrowserContext>()
const contexts = new Set<BrowserContext>()

function wakePages(): void {
  for (const context of contexts)
    for (const page of context.pages())
      void page
        .evaluate(() =>
          (globalThis as { __obsidionWakePolls?: () => void }).__obsidionWakePolls?.(),
        )
        .catch((err: unknown) => {
          if (!page.isClosed()) console.warn(`[world] could not wake ${page.url()}:`, err)
        })
}

async function waitingPolls(page: Page): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const stacks = await Promise.race([
      page.evaluate(() =>
        (globalThis as { __obsidionWaitingPolls?: () => string[] }).__obsidionWaitingPolls?.(),
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("no answer in 2 s")), 2_000)
      }),
    ])
    const frames = (stacks ?? []).map((stack) =>
      stack
        .split("\n")
        .slice(2, 6)
        .map((line) => line.trim())
        .join(" < "),
    )
    return `[waiting polls] ${page.url()} (${frames.length}):\n  ${frames.join("\n  ")}`
  } catch (err) {
    return `[waiting polls] could not read ${page.url()}: ${String(err)}`
  } finally {
    clearTimeout(timer)
  }
}

let opened: BrowserContext[] | undefined
let closedState: string[] = []

async function failureState(page: Page, label: string): Promise<string[]> {
  return SNAPSHOT
    ? [await waitingPolls(page), await pageState(page, label)]
    : [await pageState(page, label)]
}

const tracked = new WeakSet<Browser>()

function trackContexts(browser: Browser): void {
  if (tracked.has(browser)) return
  tracked.add(browser)
  const newContext = browser.newContext.bind(browser)
  browser.newContext = async (options) => {
    const context = await newContext(options)
    if (!opened) return context
    const label = `context ${opened.push(context) - 1}`
    const close = context.close.bind(context)
    context.close = async (closeOptions) => {
      if (opened?.includes(context))
        for (const [i, page] of context.pages().entries())
          closedState.push(...(await failureState(page, `${label} page ${i} (closed)`)))
      await close(closeOptions)
    }
    return context
  }
}

async function watchContexts(
  browser: Browser,
  context: BrowserContext,
  use: (c: BrowserContext) => Promise<void>,
  testInfo: TestInfo,
) {
  trackContexts(browser)
  opened = [context]
  closedState = []
  const ours = opened
  try {
    await use(context)
  } finally {
    opened = undefined
  }
  if (testInfo.status === testInfo.expectedStatus) return
  const open = ours.flatMap((c, n) =>
    c.pages().map((page, i) => ({ page, label: `context ${n} page ${i}` })),
  )
  const lines = await Promise.all(open.map(({ page, label }) => failureState(page, label)))
  for (const line of [...closedState, ...lines.flat()]) console.log(line)
}

export function worldAccountDb(): E2EWorld["accountDb"] | undefined {
  return current?.accountDb
}

async function routeToWorld(context: BrowserContext): Promise<void> {
  if (routed.has(context)) return
  routed.add(context)
  contexts.add(context)
  context.on("close", () => contexts.delete(context))
  await context.addInitScript((foreignMs) => {
    ;(globalThis as { __KV_SKIP_VALUE_HASH?: boolean }).__KV_SKIP_VALUE_HASH = true
    const page = globalThis as {
      __OBSIDION_POLLS_SIGNALLED?: boolean
      __OBSIDION_FOREIGN_POLL_MS?: number
      __OBSIDION_POLLS_TRACE?: boolean
    }
    page.__OBSIDION_POLLS_SIGNALLED = true
    page.__OBSIDION_POLLS_TRACE = true
    page.__OBSIDION_FOREIGN_POLL_MS = foreignMs
  }, FOREIGN_POLL_MS)
  await context.route(PLACEHOLDER_ORIGIN, fulfillFromWorld)
  if (walletOrigin) await context.route(`${walletOrigin}/svc/**`, fulfillService)
  await routeOutside(context)
}

export const test = SNAPSHOT
  ? base.extend<{ world: E2EWorld }, { routedBrowser: Browser; warmWorld: void; wallet: string }>({
      wallet: [
        async ({ playwright }, use) => {
          void playwright
          const { origin, close } = await serveDist()
          walletOrigin = origin
          await use(origin)
          walletOrigin = undefined
          await close()
        },
        { scope: "worker", auto: true },
      ],
      baseURL: async ({ wallet }, use) => use(wallet),
      warmWorld: [
        async ({ wallet }, use) => {
          void wallet
          const startE2EWorld = await loadWorld()
          await (await startE2EWorld(SNAPSHOT)).stop()
          await use()
        },
        { scope: "worker", auto: true, timeout: 300_000 },
      ],
      routedBrowser: [
        async ({ browser }, use) => {
          const newContext = browser.newContext.bind(browser)
          browser.newContext = async (options) => {
            const context = await newContext(options)
            await routeToWorld(context)
            return context
          }
          await use(browser)
        },
        { scope: "worker", auto: true },
      ],
      world: [
        async ({ warmWorld }, use) => {
          void warmWorld
          const startE2EWorld = await loadWorld()
          const world = await startE2EWorld(SNAPSHOT)
          current = world
          const offWake = world.onChange(wakePages)
          Object.assign(process.env, world.env)
          bindL1Env()
          try {
            await use(world)
          } finally {
            current = undefined
            offWake()
            await world.stop()
          }
        },
        { auto: true, timeout: 180_000 },
      ],
      context: async ({ browser, context, world }, use, testInfo) => {
        void world
        await routeToWorld(context)
        takeUnlistedRequests()
        await watchContexts(browser, context, use, testInfo)
        const outside = takeUnlistedRequests()
        if (outside.length)
          throw new Error(
            `requests outside the test world, which e2e/support/outside.ts does not list:\n  ${[
              ...new Set(outside),
            ].join("\n  ")}`,
          )
      },
    })
  : base.extend({
      context: async ({ browser, context }, use, testInfo) =>
        watchContexts(browser, context, use, testInfo),
    })
