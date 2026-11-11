/**
 * The specs' `test` when E2E_WORLD_SNAPSHOT is set (playwright.light.config.ts): every test runs in its own
 * world (`packages/tooling/sandbox-env/scripts/e2e-world`), a light node and L1 restored from the generated snapshot
 * with the sandbox's services and a fixture coordinator, all in this worker process at placeholder origins
 * (`*.e2e.invalid`), with no port open. The test process finds it through the shared stack's env names (in-process
 * `fetch` reaches the placeholders); every browser context's requests to them are answered from here. Without the
 * snapshot env this is Playwright's own `test`.
 */
import { test as base, type Browser, type BrowserContext, type Page } from "@playwright/test"
import type { E2EWorld, StartE2EWorld } from "../../../tooling/sandbox-env/scripts/e2e-world/types"
import { bindL1Env } from "./l1"
import { routeOutside, takeUnlistedRequests } from "./outside"
import { fulfillFromWorld, fulfillService, serveDist } from "./worldRoute"

export { devices, expect } from "@playwright/test"
export type { ConsoleMessage, Page } from "@playwright/test"

const SNAPSHOT = process.env.E2E_WORLD_SNAPSHOT
/** Where this worker serves the built wallet from disk, once its server is up. */
let walletOrigin: string | undefined
const PLACEHOLDER_ORIGIN = /^http:\/\/[a-z0-9-]+\.e2e\.invalid(?=\/|$)/

/**
 * In a world every wallet poll waits for the world's signal, sent on each change of its chains, and never for a
 * timer; on a live stack each poll keeps its own interval.
 */
export const signalledPolls = Boolean(SNAPSHOT)
/** The pace of the loops no signal reaches (a viem client's own polling). */
const FOREIGN_POLL_MS = 100

/**
 * The world's module, loaded by a specifier the compiler does not follow: its imports reach every service's sources,
 * which sandbox-env's typecheck covers under their own settings, not the wallet's.
 */
const WORLD_MODULE = "../../../tooling/sandbox-env/scripts/e2e-world/world"
const loadWorld = async (): Promise<StartE2EWorld> =>
  ((await import(WORLD_MODULE)) as { startE2EWorld: StartE2EWorld }).startE2EWorld

let current: E2EWorld | undefined
const routed = new WeakSet<BrowserContext>()
/** The open contexts this world answers, whose pages it wakes when its state changes. */
const contexts = new Set<BrowserContext>()

/** Ends every page's poll waits: the world's chains just moved. */
function wakePages(): void {
  for (const context of contexts)
    for (const page of context.pages())
      void page
        .evaluate(() =>
          (globalThis as { __obsidionWakePolls?: () => void }).__obsidionWakePolls?.(),
        )
        // A page that closed meanwhile has nothing left to wake.
        .catch((err: unknown) => {
          if (!page.isClosed()) console.warn(`[world] could not wake ${page.url()}:`, err)
        })
}

/** The poll waits a page was still in, as one log line. A page that doesn't answer in 2 s is skipped. */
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

/** The waiting polls of the contexts a spec closed itself, printed if its test fails. */
let closedPolls: string[] = []

/** The world's account-service database, for a spec that seeds it directly (onboarding/earned-tag). */
export function worldAccountDb(): E2EWorld["accountDb"] | undefined {
  return current?.accountDb
}

async function routeToWorld(context: BrowserContext): Promise<void> {
  if (routed.has(context)) return
  routed.add(context)
  contexts.add(context)
  context.on("close", () => contexts.delete(context))
  await context.addInitScript((foreignMs) => {
    // The patched kv-store's OPFS rows skip hashing their value, which costs seconds for a contract artifact.
    ;(globalThis as { __KV_SKIP_VALUE_HASH?: boolean }).__KV_SKIP_VALUE_HASH = true
    // The world answers in milliseconds, so no poll waits a live network's interval for it.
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
      // The built wallet at an origin of its own, for every context in this worker.
      wallet: [
        // Playwright reads a fixture's needs from its first parameter's pattern, which may not be empty.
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
      // A process's first world loads every service's modules and builds its one-time state (the enclave, the
      // migrated database template): seconds of CPU, which all workers spend at once. Spent here, before any test,
      // it never overlaps a test's page boot, and every test's world is a warm one.
      warmWorld: [
        async ({ wallet }, use) => {
          void wallet
          const startE2EWorld = await loadWorld()
          await (await startE2EWorld(SNAPSHOT)).stop()
          await use()
        },
        { scope: "worker", auto: true, timeout: 300_000 },
      ],
      // Contexts a spec opens itself (a second wallet) need the routes too.
      routedBrowser: [
        async ({ browser }, use) => {
          const newContext = browser.newContext.bind(browser)
          browser.newContext = async (options) => {
            const context = await newContext(options)
            await routeToWorld(context)
            const close = context.close.bind(context)
            context.close = async (closeOptions) => {
              for (const page of context.pages()) closedPolls.push(await waitingPolls(page))
              await close(closeOptions)
            }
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
      context: async ({ context, world }, use, testInfo) => {
        void world
        await routeToWorld(context)
        closedPolls = []
        takeUnlistedRequests()
        await use(context)
        const outside = takeUnlistedRequests()
        if (testInfo.status !== testInfo.expectedStatus) {
          // A step that never came, with every poll waiting for a signal, is a change nothing signalled: name
          // what was still waiting.
          const open = await Promise.all([...contexts].flatMap((c) => c.pages()).map(waitingPolls))
          for (const line of [...closedPolls, ...open]) console.log(line)
        }
        if (outside.length)
          throw new Error(
            `requests outside the test world, which e2e/support/outside.ts does not list:\n  ${[
              ...new Set(outside),
            ].join("\n  ")}`,
          )
      },
    })
  : base
