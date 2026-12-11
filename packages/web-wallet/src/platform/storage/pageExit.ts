/**
 * Leaving the page once its OPFS writers have stopped and the wallet database holds every queued
 * write. It sits apart from `walletStorage.ts` because `test/setup.ts` loads that module before any
 * suite's mocks, so the front-core import here must stay out of it.
 */
import { bestEffort } from "@obsidion/core/errors"
import { within } from "@obsidion/front-core"
import { walletStorage } from "./walletStorage"

// eslint-disable-next-line no-restricted-syntax, local/listener-set -- ZKM-1778
const exitSteps = new Set<() => Promise<void> | void>()
// eslint-disable-next-line no-restricted-syntax, local/listener-set -- ZKM-1778
const exitChecks = new Set<() => boolean>()

/**
 * Work to stop before this page navigates away, run in the order added; the returned function
 * removes it. Chrome crashes the tab when a navigation tears down a worker in the middle of an
 * OPFS sync-handle write, so every worker that writes OPFS stops first.
 */
export function beforePageExit(step: () => Promise<void> | void): () => void {
  exitSteps.add(step)
  return () => void exitSteps.delete(step)
}

/**
 * A check, such as asking the user, that a page exit passes before it stops anything; false keeps
 * the page. The browser's own leave prompt comes too late: a user who stays there keeps a page
 * whose work has already stopped. The returned function removes it.
 */
export function confirmPageExit(check: () => boolean): () => void {
  exitChecks.add(check)
  return () => void exitChecks.delete(check)
}

/** Navigates once every queued write has committed. A lost background write is reported, not fatal. */
export async function leavePage(url: string, replace = false): Promise<void> {
  if (!(await releaseForExit())) return
  if (replace) location.replace(url)
  else location.assign(url)
}

export async function reloadPage(): Promise<void> {
  if (await releaseForExit()) location.reload()
}

/**
 * Nothing an exit waits on may trap the user on the page: a step that runs this long, or a
 * database with no write saved for this long, is given up. A queue that keeps saving is waited
 * out however long it is.
 */
const EXIT_STALL_MS = 5_000

/**
 * Leaves no worker writing OPFS: the writers stop, then every queued write saves. The store stays
 * open, idle, for the page's last render; an open handle with no write in flight is safe. False,
 * with nothing stopped, when a check keeps the page.
 */
async function releaseForExit(): Promise<boolean> {
  if (![...exitChecks].every((check) => check())) return false
  for (const step of exitSteps)
    await bestEffort(
      "unknown",
      within(Promise.resolve().then(step), "exit step", { ms: EXIT_STALL_MS }),
    )
  await flushForExit()
  return true
}

async function flushForExit(): Promise<void> {
  const flushed = walletStorage.flush().then(() => true)
  let saved = () => {}
  const off = walletStorage.onCommit(() => saved())
  // Each saved write starts the bound again.
  const waitOut = async () => {
    let done = false
    while (!done) {
      const commit = new Promise<false>((resolve) => (saved = () => resolve(false)))
      done = await within(Promise.race([flushed, commit]), "exit flush", { ms: EXIT_STALL_MS })
    }
  }
  try {
    await bestEffort("storage.unavailable", waitOut())
  } finally {
    off()
  }
}
