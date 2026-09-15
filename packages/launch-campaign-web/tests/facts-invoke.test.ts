import { afterEach, describe, expect, it, vi } from "vitest"
const { send, client, select } = vi.hoisted(() => ({
  send: vi.fn(),
  client: vi.fn(),
  select: vi.fn(),
}))
vi.mock("@aws-sdk/client-lambda", () => ({
  LambdaClient: class {
    constructor(options: unknown) {
      client(options)
    }
    send = send
  },
  InvokeCommand: class {
    constructor(public input: unknown) {}
  },
}))
vi.mock("../scripts/aws-profile", () => ({
  selectAwsProfile: select,
  defaultRegion: (tier: string) => (tier === "dev" ? "eu-west-2" : "us-east-1"),
}))
const originalArgv = process.argv

afterEach(() => {
  process.argv = originalArgv
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})
describe("facts AWS operator command", () => {
  it.each(["staging", "prod", "dev"])("routes %s and preserves task arguments", async (tier) => {
    vi.resetModules()
    vi.stubEnv("AWS_REGION", "")
    delete process.env.AWS_REGION
    process.argv = ["node", "invoke", tier, "--", "--dry", "--limit", "42"]
    vi.spyOn(console, "log").mockImplementation(() => {})
    send.mockResolvedValue({
      Payload: new TextEncoder().encode(JSON.stringify({ status: "dry-run" })),
    })
    await import("../scripts/invoke-facts-forward")
    expect(select).toHaveBeenCalledWith(tier)
    expect(client).toHaveBeenCalledWith({ region: tier === "dev" ? "eu-west-2" : "us-east-1" })
    expect(send.mock.calls[0][0].input).toEqual({
      FunctionName: `launch-campaign-${tier === "dev" ? "api" : "facts"}-${tier}`,
      Payload: JSON.stringify({ lcwTask: "lcw.facts-forward", argv: ["--dry", "--limit", "42"] }),
    })
  })
})
