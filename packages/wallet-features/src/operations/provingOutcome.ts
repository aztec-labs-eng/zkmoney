/** A send's proving report: the stage it reached, and whether it finished or the user cancelled it. */
export interface ProvingOutcome {
  start(stage: string): void
  updateStage(stage: string): void
  finish(): void
  cancel(): void
}
