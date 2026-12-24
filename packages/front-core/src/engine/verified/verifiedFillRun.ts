import { memoryStore, type Store } from "../store/store"

/**
 * The verified pool fill's newest run, for the `since` it fills for, ms: `running` once it commits
 * to deriving and authorizing, `done` once it ends clean, its early returns included, and `failed`
 * once it throws, until its retry commits again.
 */
export interface VerifiedFillRun {
  since: number
  state: "running" | "done" | "failed"
}

/**
 * The Store of the fill's newest run, empty until a run commits or ends. The Session holds it, so
 * a deposit screen opened later still reads the run that started with the Session.
 */
export const verifiedFillRunStore = (): Store<VerifiedFillRun | undefined> =>
  memoryStore<VerifiedFillRun | undefined>(undefined)
