/** Who holds the wallet's anchor pin: one send at a time, and the next waits its turn. */
export interface SendTurns {
  /** Runs `send` once every send asked for before it has ended. */
  turn<T>(send: () => Promise<T>): Promise<T>
}

/** Turns in call order, for a host with no prover of its own. */
export function serialTurns(): SendTurns {
  let last: Promise<unknown> = Promise.resolve()
  return {
    turn(send) {
      const run = last.then(send)
      last = run.catch(() => undefined)
      return run
    },
  }
}
