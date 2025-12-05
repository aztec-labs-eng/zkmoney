import { EventEmitter } from "events"

export type ProvingStage = "simulating" | "witness-generation" | "proving" | "mining"

export interface ProvingProgressEvent {
  stage: ProvingStage
  startTime: number
}

class ProvingProgressEmitter extends EventEmitter {
  emitStageStart(stage: ProvingStage) {
    // console.log(`[ProvingProgress] 🚀 EMITTING stage-start: ${stage}`)
    this.emit("stage-start", { stage, startTime: Date.now() })
  }

  emitStageComplete(stage: ProvingStage) {
    // console.log(`[ProvingProgress] ✅ EMITTING stage-complete: ${stage}`)
    this.emit("stage-complete", { stage })
  }
}

// Global singleton
export const provingProgress = new ProvingProgressEmitter()

