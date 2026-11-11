// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest"
import { ManifestUnavailableError } from "../../../src/features/migration/freezeWatch"
import { residualProbes } from "../../../src/features/migration/residualProbe"
import type { Session } from "../../../src/session/session"
import { openTestSession } from "../../support/session"
import { sandboxConfig } from "../../support/seedBootConfig"

const config = await sandboxConfig()

let session: Session | undefined
afterEach(() => session?.close())

describe("residualProbes", () => {
  it("hands the probe's manifest error to each reader of its load, unchanged", async () => {
    session = openTestSession({
      config: {
        ...config,
        sourceRollupIssues: [
          { profileUrl: "https://profile.test", code: "UNKNOWN", message: "down" },
        ],
      },
      wallet: {},
      account: {},
    })
    const probe = residualProbes(
      session.page.query,
      session as Parameters<typeof residualProbes>[1],
    )(undefined)
    const [first, second] = await Promise.allSettled([probe.read(), probe.read()])

    expect(first.status === "rejected" && first.reason).toBeInstanceOf(ManifestUnavailableError)
    expect(second.status === "rejected" && second.reason).toBe(
      first.status === "rejected" && first.reason,
    )
  })
})
