// The page's part of the account's messaging. Node has no Worker or OPFS, as a web view that cannot
// run the client.
import { memoryStore } from "@obsidion/front-core/headless"
import type { WebXmtpEnv } from "@obsidion/front-core/opfs"
import { describe, expect, it } from "vitest"
import { pageMessaging } from "../src/app/messaging"

const port = (env: WebXmtpEnv = "dev") =>
  pageMessaging({
    env,
    clock: { now: () => 0, seconds: memoryStore(0).readonly },
    secretKey: async () => undefined,
  })

describe("the page's messaging", () => {
  it("says the client cannot run where the web view has no Worker or OPFS", () => {
    expect(port().supported).toBe(false)
  })

  it("syncs the account's other installations, except on a local network", () => {
    expect(port("dev").deviceSync).toBe(true)
    expect(port("local").deviceSync).toBe(false)
  })

  it("refuses the client's database key without the account's secret", async () => {
    await expect(port().deriveDbKey()).rejects.toMatchObject({ code: "invariant" })
  })
})
