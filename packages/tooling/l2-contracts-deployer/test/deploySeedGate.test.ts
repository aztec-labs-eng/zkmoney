import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"

vi.mock("@aztec-labs/aztec/deploy", () => ({ runDeployment: vi.fn() }))
vi.mock("../src/fpc/bootstrapPasswordFpcForDeploy.js", () => ({
  bootstrapPasswordFpcForDeploy: vi.fn(),
}))

import { runDeployment } from "@aztec-labs/aztec/deploy"
import { bootstrapPasswordFpcForDeploy } from "../src/fpc/bootstrapPasswordFpcForDeploy.js"
import { deployContracts } from "../src/deploy.js"

describe("the seed envelope gates the deploy before any chain call", () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it("a malformed seed stops the run with no bootstrap and no deployment", async () => {
    const dir = mkdtempSync(join(tmpdir(), "seed-gate-"))
    dirs.push(dir)
    const slicePath = join(dir, "contracts.json")
    writeFileSync(
      slicePath,
      JSON.stringify({
        contracts: {
          claimFpc: {
            address: "0x" + "0a".repeat(32),
            meta: { policyManifest: {}, retired: [{ address: "0x0bb", policyManifest: {} }] },
          },
        },
      }),
    )

    await expect(
      deployContracts({
        network: Network.SANDBOX,
        version: "0.0.3",
        manifestSlicePath: slicePath,
        sourceCommit: "a".repeat(40),
      }),
    ).rejects.toThrow(/retired\[0\]\.address is not a 32-byte address/)

    expect(bootstrapPasswordFpcForDeploy).not.toHaveBeenCalled()
    expect(runDeployment).not.toHaveBeenCalled()
  })
})
