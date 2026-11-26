import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"

vi.mock("@aztec-labs/aztec/deploy", () => ({ runDeployment: vi.fn() }))
vi.mock("../src/fpc/bootstrapPasswordFpcForDeploy.js", () => ({
  bootstrapPasswordFpcForDeploy: vi.fn(),
}))
vi.mock("../src/oxideEnv.js", () => ({ loadOxideTupleForDeploy: vi.fn() }))
vi.mock("../src/registrationBeneficiary.js", () => ({ ensureFunderBeneficiary: vi.fn() }))
vi.mock("../src/accountFactory.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/accountFactory.js")>()),
  validateFactoryOnChain: vi.fn(),
}))
vi.mock("../src/manifestSlice.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/manifestSlice.js")>()),
  writeManifestEnvelope: vi.fn(),
}))

import { runDeployment } from "@aztec-labs/aztec/deploy"
import { bootstrapPasswordFpcForDeploy } from "../src/fpc/bootstrapPasswordFpcForDeploy.js"
import { loadOxideTupleForDeploy } from "../src/oxideEnv.js"
import { ensureFunderBeneficiary } from "../src/registrationBeneficiary.js"
import { validateFactoryOnChain } from "../src/accountFactory.js"
import { writeManifestEnvelope } from "../src/manifestSlice.js"
import { deployContracts } from "../src/deploy.js"

const ENV_KEYS = ["ADMIN_SECRET_KEY", "GOOGLE_CLIENT_ID"] as const
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))

describe("an FPC funder that is not the table's beneficiary gates the deploy before any chain call", () => {
  beforeEach(() => {
    process.env.ADMIN_SECRET_KEY = "0x" + "1".repeat(64)
    process.env.GOOGLE_CLIENT_ID = "client.apps.googleusercontent.com"
    vi.mocked(loadOxideTupleForDeploy).mockResolvedValue({
      tuple: {
        registry: "0x" + "1".repeat(40),
        namePortal: "0x" + "2".repeat(40),
        accountFactory: "0x" + "4".repeat(40),
        forwardingTable: "0x" + "6".repeat(40),
        fpcFunder: "0x" + "5".repeat(40),
      } as unknown as OxideEnvTuple,
      manifestUrl: "manifest.json",
    })
    vi.mocked(ensureFunderBeneficiary).mockRejectedValue(
      new Error("FPC funder is not the registration-fee beneficiary"),
    )
  })
  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    vi.clearAllMocks()
  })

  it("stops the run with no factory check, no bootstrap, no deployment and no envelope", async () => {
    await expect(deployContracts({ network: Network.SANDBOX, version: "0.0.3" })).rejects.toThrow(
      /not the registration-fee beneficiary/,
    )

    expect(ensureFunderBeneficiary).toHaveBeenCalledTimes(1)
    expect(ensureFunderBeneficiary).toHaveBeenCalledWith(
      expect.objectContaining({
        forwardingTable: "0x" + "6".repeat(40),
        fpcFunder: "0x" + "5".repeat(40),
      }),
    )
    expect(validateFactoryOnChain).not.toHaveBeenCalled()
    expect(bootstrapPasswordFpcForDeploy).not.toHaveBeenCalled()
    expect(runDeployment).not.toHaveBeenCalled()
    expect(writeManifestEnvelope).not.toHaveBeenCalled()
  })
})
