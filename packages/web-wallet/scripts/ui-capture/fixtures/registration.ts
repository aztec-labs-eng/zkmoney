import * as actual from "@obsidion/wallet-features/flows/registration/registrationFront"
import { fixtureState } from "./control"
export * from "@obsidion/wallet-features/flows/registration/registrationFront"

export const buildPageDetectionDeps: typeof actual.buildPageDetectionDeps = async (...args) => {
  if (!fixtureState()) return actual.buildPageDetectionDeps(...args)
  return {} as Awaited<ReturnType<typeof actual.buildPageDetectionDeps>>
}
