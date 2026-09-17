import type { ChildProcess } from "node:child_process"

/** Include descendants even when the pnpm/shell group leader has already exited. */
export function stopGroup(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM") {
  if (!child.pid) return
  try {
    process.kill(-child.pid, signal)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error
  }
}

export async function waitForExit(
  process: { child: ChildProcess; done: Promise<number> },
  timeoutMs: number,
  signal: AbortSignal,
  graceMs = 5000,
) {
  let timer: NodeJS.Timeout | undefined
  let onAbort: () => void
  const interrupted = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Process exceeded its timeout")), timeoutMs)
    onAbort = () => reject(signal.reason)
    signal.addEventListener("abort", onAbort, { once: true })
    if (signal.aborted) onAbort()
  })
  try {
    const code = await Promise.race([process.done, interrupted])
    signal.throwIfAborted()
    if (code !== 0) throw new Error(`Process exited ${code}`)
  } catch (error) {
    stopGroup(process.child)
    let grace: NodeJS.Timeout | undefined
    await Promise.race([
      process.done.catch(() => {}),
      new Promise((resolve) => {
        grace = setTimeout(resolve, graceMs)
      }),
    ])
    clearTimeout(grace)
    stopGroup(process.child, "SIGKILL")
    throw error
  } finally {
    clearTimeout(timer)
    signal.removeEventListener("abort", onAbort!)
  }
}
