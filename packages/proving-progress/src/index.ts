import { EventEmitter } from "eventemitter3"

export const ProvingStage = {
  Simulating: "simulating",
  Witgen: "witgen",
  Proving: "proving",
  Mining: "mining",
} as const

export type ProvingStage = (typeof ProvingStage)[keyof typeof ProvingStage]

export interface ProvingProgressEvent {
  stage: ProvingStage
  startTime: number
}

class ProvingProgressEmitter extends EventEmitter {
  emitStageStart(stage: ProvingStage) {
    this.emit("stage-start", { stage, startTime: Date.now() })
  }

  emitStageComplete(stage: ProvingStage) {
    this.emit("stage-complete", { stage })
  }

  emitReset() {
    this.emit("reset")
  }
}

export const provingProgress = new ProvingProgressEmitter()
