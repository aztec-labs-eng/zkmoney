import * as actual from "../../../src/features/registration/webRegistration"
import { fixtureState } from "./control"
export * from "../../../src/features/registration/webRegistration"

export const buildWebDetectionDeps: typeof actual.buildWebDetectionDeps = async (...args) => {
  if (!fixtureState()) return actual.buildWebDetectionDeps(...args)
  return {} as Awaited<ReturnType<typeof actual.buildWebDetectionDeps>>
}
