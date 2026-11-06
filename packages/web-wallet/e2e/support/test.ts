/**
 * The specs' `test` when E2E_WORLD_SNAPSHOT is set (playwright.light.config.ts): every test runs in its own
 * world (`packages/tooling/sandbox-env/scripts/e2e-world`), a light node and L1 restored from the generated snapshot
 * with the sandbox's services and a fixture coordinator, all in this worker process at placeholder origins
 * (`*.e2e.invalid`), with no port open. The test process finds it through the shared stack's env names (in-process
 * `fetch` reaches the placeholders); every browser context's requests to them are answered from here. Without the
 * snapshot env this is Playwright's own `test`.
 */
import { test as base, type Browser, type BrowserContext } from "@playwright/test"
import type { E2EWorld, StartE2EWorld } from "../../../tooling/sandbox-env/scripts/e2e-world/types"
import { bindL1Env } from "./l1"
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
        .catch(() => {})
}

/** The world's account-service database, for a spec that seeds it directly (onboarding/earned-tag). */
export function worldAccountDb(): E2EWorld["accountDb"] | undefined {
  return current?.accountDb
}

async function routeToWorld(context: BrowserContext): Promise<void> {
  if (routed.has(context)) return
  routed.add(context)
  contexts.add(context)
  context.on("close", () => contexts.delete(context))
  // The light node checks no proofs, so the PXE takes the kernels' outputs from its simulator
  // instead of executing the kernel circuits (the patched PXE's flag, which a page has no env for).
  await context.addInitScript((foreignMs) => {
    ;(globalThis as { __PXE_SIMULATED_KERNELS?: boolean }).__PXE_SIMULATED_KERNELS = true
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
}

export const test = SNAPSHOT
  ? base.extend<{ world: E2EWorld }, { routedBrowser: Browser; warmWorld: void; wallet: string }>({
      // The built wallet at an origin of its own, for every context in this worker.
      wallet: [
        async ({}, use) => {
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
        async ({}, use) => {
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
            return context
          }
          await use(browser)
        },
        { scope: "worker", auto: true },
      ],
      world: [
        async ({}, use) => {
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
        await use(context)
        if (testInfo.status === testInfo.expectedStatus) return
        // A step that never came, with every poll waiting for a signal, is a change nothing signalled: name
        // what was still waiting.
        for (const page of contexts.size ? [...contexts].flatMap((c) => c.pages()) : [])
          await page
            .evaluate(() =>
              (
                globalThis as { __obsidionWaitingPolls?: () => string[] }
              ).__obsidionWaitingPolls?.(),
            )
            .then((stacks) => {
              const frames = (stacks ?? []).map((stack) =>
                stack
                  .split("\n")
                  .slice(2, 6)
                  .map((line) => line.trim())
                  .join(" < "),
              )
              console.log(
                `[waiting polls] ${page.url()} (${frames.length}):\n  ${frames.join("\n  ")}`,
              )
            })
            .catch(() => {})
      },
    })
  : base
