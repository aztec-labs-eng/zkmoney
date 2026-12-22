export interface ProvingOutcome {
  start(stage: string): void
  updateStage(stage: string): void
  finish(): void
  cancel(): void
}
