import * as actual from "@obsidion/wallet-features/engine/registration/registrationDetection"
import { currentRegistration, loadedRegistrations } from "@obsidion/front-core"
import { captureSession, fixtureState, operation } from "./control"
import { putRegistration } from "./registration-seed"
export * from "@obsidion/wallet-features/engine/registration/registrationDetection"

export const runDetectionTick: typeof actual.runDetectionTick = async (...args) => {
  if (!fixtureState()) return actual.runDetectionTick(...args)
  // The background task's ticks leave the seeded records as they are.
  if (!args[1]?.force) return { outcome: "pending", nextMs: 0 }
  await operation("registration-check")
  const session = captureSession()
  const record = currentRegistration(loadedRegistrations(session.registrations))
  if (record)
    await putRegistration(session, {
      ...record,
      broadcast: true,
      retries: 0,
      startTime: Date.now(),
    })
  return { outcome: "pending", nextMs: 0 }
}
