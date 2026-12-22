import { bestEffort } from "@obsidion/core/errors"
import { within } from "@obsidion/front-core"
import { walletStorage } from "./walletStorage"

export async function leavePage(url: string, replace = false): Promise<void> {
  await flushForExit()
  if (replace) location.replace(url)
  else location.assign(url)
}

export async function reloadPage(): Promise<void> {
  await flushForExit()
  location.reload()
}

const EXIT_STALL_MS = 5_000

async function flushForExit(): Promise<void> {
  const flushed = walletStorage.flush().then(() => true)
  let saved = () => {}
  const off = walletStorage.onCommit(() => saved())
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
