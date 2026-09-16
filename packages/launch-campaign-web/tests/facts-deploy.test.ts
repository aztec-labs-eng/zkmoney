import { createHash } from "node:crypto"
import { afterEach, expect, it, vi } from "vitest"

const { execute, send, wait, select } = vi.hoisted(() => ({
  execute: vi.fn(),
  send: vi.fn(),
  wait: vi.fn(),
  select: vi.fn(),
}))
vi.mock("node:child_process", () => ({ execFileSync: execute }))
vi.mock("node:fs", () => ({ readFileSync: () => Buffer.from("toy-lambda-zip") }))
vi.mock("../scripts/aws-profile", () => ({
  selectAwsProfile: select,
  defaultRegion: () => "us-east-1",
}))
vi.mock("@aws-sdk/client-lambda", () => {
  class Command {
    constructor(public input: unknown) {}
  }
  return {
    LambdaClient: class {
      send = send
    },
    GetFunctionCommand: Command,
    InvokeCommand: Command,
    ResourceNotFoundException: class extends Error {},
    UpdateFunctionCodeCommand: Command,
    waitUntilFunctionUpdatedV2: wait,
  }
})
const originalArgv = process.argv

afterEach(() => {
  process.argv = originalArgv
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it("isolates Terraform backends across staging, prod, and staging local rollouts", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {})
  vi.stubEnv("TF_DATA_DIR", "/tmp/unrelated-inherited-backend")
  send.mockResolvedValue({ Payload: new TextEncoder().encode("{}") })
  wait.mockResolvedValue({})
  const digest = createHash("sha256").update("toy-lambda-zip").digest("base64")
  const directories: string[] = []
  for (const tier of ["staging", "prod", "staging"]) {
    execute.mockClear()
    vi.resetModules()
    process.argv = ["node", "deploy-backend", tier]
    await import("../scripts/deploy-backend")
    const scripts = execute.mock.calls.filter(([command]) => command === "bash")
    expect(scripts.map(([, [script]]) => script)).toEqual([
      ".github/scripts/tf-apply.sh",
      ".github/scripts/campaign-facts.sh",
      ".github/scripts/tf-apply.sh",
    ])
    const [provision, readiness, activate] = scripts
    expect(provision[2].env.FACTS_PHASE).toBe("provision")
    expect(readiness[1]).toEqual([
      ".github/scripts/campaign-facts.sh",
      "ready",
      tier,
      "--expected-sha",
      digest,
    ])
    expect(activate[2].env.FACTS_PHASE).toBe("activate")
    expect(activate[2].env.FACTS_CODE_SHA256).toBe(digest)
    expect(provision[2].env.TF_DATA_DIR).toMatch(
      new RegExp(`/iac/launch-campaign/\\.terraform-${tier}$`),
    )
    for (const call of [readiness, activate]) {
      expect(call[2].env.TF_DATA_DIR).toBe(provision[2].env.TF_DATA_DIR)
    }
    directories.push(provision[2].env.TF_DATA_DIR)
  }
  expect(directories[0]).not.toBe(directories[1])
  expect(directories[2]).toBe(directories[0])
})
