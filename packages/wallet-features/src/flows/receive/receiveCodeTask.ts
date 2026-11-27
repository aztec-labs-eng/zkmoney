/**
 * Receive's code while Receive shows: the Task that opens it, replaces it while it waits for an
 * address or is stale, and mints the next one after a payment, and the turn every write to it takes.
 */
import { WalletError } from "@obsidion/core/errors"
import {
  createTurn,
  task,
  within,
  type ReceiveCode,
  type ReceiveVisits,
  type Service,
  type Task,
} from "@obsidion/front-core/headless"
import { codeNeedsReplacing, currentCode, openCode, type CodeDeps } from "../../receive/receiveCode"

/** How often a failed, stale or address-less code is retried. */
const POLL_MS = 10_000

/** A write to the code: the code it leaves. */
export type CodeWrite = (deps: CodeDeps, now: number) => Promise<ReceiveCode>

export interface ReceiveCodeWork {
  task: Task
  visits: ReceiveVisits
  /**
   * What the wallet's code reads and writes, once a mint's Services are ready; null while the
   * account can't mint one.
   */
  ready(signal: AbortSignal): Promise<CodeDeps | null>
  /**
   * Runs `change` once every write before it has settled, and shows its code in the visit it began
   * in: two mints at once would show one code and leave the other's request behind. A change still
   * waiting for its turn when `signal` aborts never starts, and one that started finishes.
   */
  write(deps: CodeDeps, change: CodeWrite, signal: AbortSignal): Promise<ReceiveCode>
}

export function receiveCodeWork({
  visits,
  needs,
  deps,
  now,
}: {
  visits: ReceiveVisits
  /** What a mint waits on. */
  needs: { contracts: Service<unknown>; token: Service<unknown> }
  /** The wallet's code deps, or null while the account can't mint a code, such as before its name is active. */
  deps: () => CodeDeps | null
  now: () => number
}): ReceiveCodeWork {
  const turn = createTurn()
  const write = (codeDeps: CodeDeps, change: CodeWrite, signal: AbortSignal) => {
    const visit = visits.visit.get().id
    const changed = turn(async () => {
      if (signal.aborted) throw new WalletError("aborted", "receive code write aborted")
      const code = await change(codeDeps, now())
      visits.apply({ type: "code", visit, opened: codeDeps.id, code })
      return code
    })
    return within(changed, "receive code write", { signal })
  }
  return {
    task: task("receiveCode", {
      needs,
      when: visits.shown,
      every: POLL_MS,
      backoff: { baseMs: POLL_MS, maxMs: POLL_MS },
      async run({ signal }) {
        const codeDeps = deps()
        if (!codeDeps) return
        const { opened, code, paid } = visits.visit.get()
        // Each visit opens on a plain code. A shown code is replaced while it waits for an address
        // or is stale, but not while the receipt shows; a paid one is replaced at once.
        if (opened !== codeDeps.id) return void (await write(codeDeps, openCode, signal))
        if (code && (paid !== undefined || !codeNeedsReplacing(code, now(), codeDeps.requester)))
          return
        await write(codeDeps, currentCode, signal)
      },
    }),
    visits,
    async ready(signal) {
      await Promise.all([needs.contracts.ready(signal), needs.token.ready(signal)])
      return deps()
    },
    write,
  }
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    /** Receive's code work; a visitor has none. */
    receiveCode: ReceiveCodeWork | null
  }
}
