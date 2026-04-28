import { EventEmitter } from "eventemitter3"

export type ProvingStage = "simulating" | "witness-generation" | "proving" | "mining"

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
