import type { SSMClient } from "@aws-sdk/client-ssm"
import { describe, expect, it } from "vitest"
import { loadEnv, resolveClientSafeInfraFacts } from "../src/facts.ts"

const STAGING = {
  env: "staging",
  awsAccountId: "1",
  awsRegion: "eu-west-2",
  ssmPrefix: "/obsidion/staging",
}

/** Two pages, so the pagination loop is exercised rather than assumed. */
function stubSSM(pages: Array<Record<string, string>>) {
  const paths: string[] = []
  let call = 0
  const client = {
    send: async (command: { input: { Path?: string } }) => {
      paths.push(command.input.Path ?? "")
      const page = pages[call++] ?? {}
      return {
        Parameters: Object.entries(page).map(([Name, Value]) => ({ Name, Value })),
        NextToken: call < pages.length ? `page-${call}` : undefined,
      }
    },
  }
  return { paths, client: client as unknown as Pick<SSMClient, "send"> }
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

describe("resolveClientSafeInfraFacts", () => {
  it("strips the prefix, keeps client-safe keys, and sorts", async () => {
    const { client, paths } = stubSSM([
      {
        "/obsidion/staging/facts/services/account-service/url": "https://account",
        "/obsidion/staging/facts/address-registry/bucket": "reg",
      },
      {
        "/obsidion/staging/facts/config-service/bucket": "cfg",
        // Not client-safe: the table name is deploy plumbing, not client config.
        "/obsidion/staging/facts/deployments/table-name": "obsidion-staging-deployments",
      },
    ])
    const facts = await resolveClientSafeInfraFacts(STAGING, client)
    expect(Object.keys(facts)).toEqual([
      "address-registry/bucket",
      "config-service/bucket",
      "services/account-service/url",
    ])
    expect(facts["config-service/bucket"]).toBe("cfg")
    expect(paths).toEqual(["/obsidion/staging/facts/", "/obsidion/staging/facts/"])
  })
})
