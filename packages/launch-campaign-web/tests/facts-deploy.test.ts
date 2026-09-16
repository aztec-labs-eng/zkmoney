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
  const directories: string[] = []
  for (const tier of ["staging", "prod", "staging"]) {
    execute.mockClear()
    vi.resetModules()
    process.argv = ["node", "deploy-backend", tier]
    await import("../scripts/deploy-backend")
    const phases = execute.mock.calls.filter(([command]) => command === "bash")
    expect(phases).toHaveLength(2)
    expect(phases.map(([, , options]) => options.env.FACTS_PHASE)).toEqual([
      "provision",
      "activate",
    ])
    expect(phases[0][2].env.TF_DATA_DIR).toMatch(
      new RegExp(`/iac/launch-campaign/\\.terraform-${tier}$`),
    )
    expect(phases[1][2].env.TF_DATA_DIR).toBe(phases[0][2].env.TF_DATA_DIR)
    directories.push(phases[0][2].env.TF_DATA_DIR)
  }
  expect(directories[0]).not.toBe(directories[1])
  expect(directories[2]).toBe(directories[0])
})
