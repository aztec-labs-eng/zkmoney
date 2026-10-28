import { afterEach, describe, expect, it } from "vitest"

import { loadTierSecrets } from "../../app.js"

const ORIGINAL_TIER = process.env.OBSIDION_TIER

/** A secrets loader that records each bundle it was asked for, instead of calling SSM. */
function recordingLoader() {
  const calls: unknown[] = []
  return { calls, load: async (opts: unknown) => void calls.push(opts) }
}

afterEach(() => {
  if (ORIGINAL_TIER === undefined) delete process.env.OBSIDION_TIER
  else process.env.OBSIDION_TIER = ORIGINAL_TIER
})

describe("loadTierSecrets — boot-time SSM wiring", () => {
  it("loads the account-service bundle for the active tier when OBSIDION_TIER is set", async () => {
    process.env.OBSIDION_TIER = "staging"
    const { calls, load } = recordingLoader()
    await loadTierSecrets(load)
    // A wrong service string or a dropped call site silently boots the task with no
    // DATABASE_URL/OXIDE_ACCOUNT_* — the exact regression the createApp(config) tests miss.
    expect(calls).toEqual([{ environment: "staging", service: "account-service" }])
  })

  it("is a no-op off-tier (OBSIDION_TIER unset), so local dev is unaffected", async () => {
    delete process.env.OBSIDION_TIER
    const { calls, load } = recordingLoader()
    await loadTierSecrets(load)
    expect(calls).toEqual([])
  })
})
