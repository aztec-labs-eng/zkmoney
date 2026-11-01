import * as actual from "../../../src/features/registration/webRegistration"
import { currentRegistration } from "@obsidion/front-core"
import { fixtureState, operation } from "./control"
import { putRegistration } from "./registration-seed"
import { session } from "../../../src/session/session"
export * from "../../../src/features/registration/webRegistration"

export const buildWebDetectionDeps: typeof actual.buildWebDetectionDeps = async (...args) => {
  if (!fixtureState()) return actual.buildWebDetectionDeps(...args)
  return {} as Awaited<ReturnType<typeof actual.buildWebDetectionDeps>>
}
export const runDetectionTick: typeof actual.runDetectionTick = async (...args) => {
  if (!fixtureState()) return actual.runDetectionTick(...args)
  await operation("registration-check")
  const record = currentRegistration(actual.loadedRegistrations(session().registrations))
  if (record)
    await putRegistration({ ...record, broadcast: true, retries: 0, startTime: Date.now() })
  return { outcome: "pending", nextMs: 0 }
}
export const runBootDetection: typeof actual.runBootDetection = async (...args) => {
  if (!fixtureState()) return actual.runBootDetection(...args)
  return { outcome: "pending", nextMs: 0 }
}
export const startDetectionLoop: typeof actual.startDetectionLoop = (...args) => {
  if (!fixtureState()) return actual.startDetectionLoop(...args)
  return () => {}
}
