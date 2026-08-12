import type { SSMClient } from "@aws-sdk/client-ssm"
import { describe, expect, it } from "vitest"
import { loadEnv, resolveConfigServiceFacts } from "../src/facts.ts"

const STAGING = {
  env: "staging",
  awsAccountId: "1",
  awsRegion: "eu-west-2",
  ssmPrefix: "/obsidion/staging",
}

function stubSSM(parameters: Record<string, string>) {
  const requested: string[][] = []
  const client = {
    send: async (command: { input: { Names?: string[] } }) => {
      requested.push(command.input.Names ?? [])
      return {
        Parameters: Object.entries(parameters).map(([Name, Value]) => ({ Name, Value })),
      }
    },
  }
  return { requested, client: client as unknown as Pick<SSMClient, "send"> }
}

describe("loadEnv", () => {
  it("reads the checked-in environment file", () => {
    const env = loadEnv("staging")
    expect(env.ssmPrefix).toBe("/obsidion/staging")
    expect(env.awsRegion).toBe("eu-west-2")
    expect(env.network).toBe("testnet")
    expect(env.profile).toBe("staging")
  })

  it("rejects an unknown environment", () => {
    expect(() => loadEnv("nosuch")).toThrow(/unknown environment/)
  })
})

describe("resolveConfigServiceFacts", () => {
  it("resolves bucket + distribution from the facts subtree", async () => {
    const { client, requested } = stubSSM({
      "/obsidion/staging/facts/config-service/bucket": "b",
      "/obsidion/staging/facts/config-service/distribution-id": "D1",
    })
    const facts = await resolveConfigServiceFacts(STAGING, client)
    expect(facts).toEqual({ bucket: "b", distributionId: "D1" })
    expect(requested[0]).toEqual([
      "/obsidion/staging/facts/config-service/bucket",
      "/obsidion/staging/facts/config-service/distribution-id",
    ])
  })

  it("fails loudly when the facts are not published", async () => {
    const { client } = stubSSM({ "/obsidion/staging/facts/config-service/bucket": "b" })
    await expect(resolveConfigServiceFacts(STAGING, client)).rejects.toThrow(
      /enable_config_service/,
    )
  })
})
