/** Attempts every owned cleanup in order and preserves the first operation or cleanup error. */
export async function withCardRecoveryCleanup<T>(
  run: () => T | Promise<T>,
  cleanup: ReadonlyArray<() => unknown | Promise<unknown>>,
): Promise<T> {
  let outcome: { ok: true; value: T } | { ok: false; error: unknown }
  try {
    outcome = { ok: true, value: await run() }
  } catch (error) {
    outcome = { ok: false, error }
  }
  for (const close of cleanup) {
    try {
      await close()
    } catch (error) {
      if (outcome.ok) outcome = { ok: false, error }
    }
  }
  if (!outcome.ok) throw outcome.error
  return outcome.value
}
