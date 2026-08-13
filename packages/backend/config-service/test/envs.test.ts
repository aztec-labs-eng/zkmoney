import { describe, expect, it } from "vitest"
import { loadEnv } from "../src/envs.ts"

describe("loadEnv", () => {
  it("reads the checked-in environment file", () => {
    const env = loadEnv("staging")
    expect(env.awsAccountId).toBe("482881544723")
    expect(env.awsRegion).toBe("eu-west-2")
    expect(env.ssmPrefix).toBe("/obsidion/staging")
    expect(env.network).toBe("testnet")
    expect(env.profile).toBe("staging")
  })

  it("rejects an unknown environment", () => {
    expect(() => loadEnv("nosuch")).toThrow(/unknown environment/)
  })
})
