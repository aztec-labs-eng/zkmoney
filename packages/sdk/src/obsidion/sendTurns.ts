import type { ProvingStage } from "@obsidion/core/types"

export interface SendProgress {
  stage(stage: ProvingStage, operationId: string, txHash?: string): void
  lastSendWait(waiting: boolean): void
}

export interface SendTurns {
  turn<T>(send: (progress: SendProgress) => Promise<T>): Promise<T>
}

const UNHEARD: SendProgress = { stage: () => undefined, lastSendWait: () => undefined }

export function serialTurns(): SendTurns {
  let last: Promise<unknown> = Promise.resolve()
  return {
    turn(send) {
      const run = last.then(() => send(UNHEARD))
      last = run.catch(() => undefined)
      return run
    },
  }
}
