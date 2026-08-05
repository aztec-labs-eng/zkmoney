/**
 * Bounding a wait that has no cancellation. Neither the sponsor upstreams nor a pg query stop when
 * we stop listening, so this bounds the WAIT, not the work — the caller must decide what an
 * abandoned operation means rather than assume it did not happen.
 */

/** Raised when the wait elapsed — never proof that the work stopped. */
export class DeadlineExceeded extends Error {}

export async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  // The abandoned work outlives this race; swallow its late settlement so a rejection that
  // arrives after we stopped listening is not an unhandled rejection.
  work.catch(() => {})
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new DeadlineExceeded()), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
