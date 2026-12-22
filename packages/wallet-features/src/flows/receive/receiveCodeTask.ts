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

const POLL_MS = 10_000

export type CodeWrite = (deps: CodeDeps, now: number) => Promise<ReceiveCode>

export interface ReceiveCodeWork {
  task: Task
  visits: ReceiveVisits
  ready(signal: AbortSignal): Promise<CodeDeps | null>
  write(deps: CodeDeps, change: CodeWrite, signal: AbortSignal): Promise<ReceiveCode>
}

export function receiveCodeWork({
  visits,
  needs,
  deps,
  now,
}: {
  visits: ReceiveVisits
  needs: { contracts: Service<unknown>; token: Service<unknown> }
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
    receiveCode: ReceiveCodeWork | null
  }
}
