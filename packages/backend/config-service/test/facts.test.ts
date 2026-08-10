import type { SSMClient } from "@aws-sdk/client-ssm"
import { describe, expect, it } from "vitest"
import { loadTarget, resolveConfigServiceFacts } from "../src/facts.ts"

const STAGING = {
  target: "staging",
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

describe("loadTarget", () => {
  it("reads the checked-in target file", () => {
    const target = loadTarget("staging")
    expect(target.ssmPrefix).toBe("/obsidion/staging")
    expect(target.awsRegion).toBe("eu-west-2")
  })

  it("rejects an unknown target", () => {
    expect(() => loadTarget("nosuch")).toThrow(/unknown target/)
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
