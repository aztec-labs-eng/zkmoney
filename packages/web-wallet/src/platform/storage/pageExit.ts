/**
 * Leaving the page once the wallet database holds every queued write. It sits apart from
 * `walletStorage.ts` because `test/setup.ts` loads that module before any suite's mocks, so the
 * front-core import here must stay out of it.
 */
import { bestEffort } from "@obsidion/core/errors"
import { within } from "@obsidion/front-core"
import { walletStorage } from "./walletStorage"

/** Navigates once every queued write has committed. A lost background write is reported, not fatal. */
export async function leavePage(url: string, replace = false): Promise<void> {
  await flushForExit()
  if (replace) location.replace(url)
  else location.assign(url)
}

export async function reloadPage(): Promise<void> {
  await flushForExit()
  location.reload()
}

/**
 * A database that stops answering must not trap the user on the page: an exit gives up once no
 * write has been saved for this long. A queue that keeps saving is waited out however long it is.
 */
const EXIT_STALL_MS = 5_000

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
