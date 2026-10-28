import { afterAll, describe, expect, it } from "vitest"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ResolvedConfig } from "../src/config.ts"
import { runListRequests } from "../src/commands/listRequests.ts"

const home = mkdtempSync(join(tmpdir(), "xmtp-bot-list-"))
afterAll(() => rmSync(home, { recursive: true, force: true }))

describe("list-requests", () => {
  it("fails with the read's error when the saved requests cannot be read", async () => {
    const config = { home, network: "sandbox" } as ResolvedConfig
    // Saved by a later version: the requests store refuses to open, while the payments read.
    mkdirSync(join(home, "sandbox", "alice"), { recursive: true })
    writeFileSync(
      join(home, "sandbox", "alice", "store.json"),
      JSON.stringify({ "acct/meta/requests": "99" }),
    )
    await expect(runListRequests({ tag: "alice", config })).rejects.toThrow()
  })
})
