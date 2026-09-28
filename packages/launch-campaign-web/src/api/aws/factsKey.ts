// The deployed facts key (factsForward.ts factUuid): one SecureString per tier, read by exact name
// each time the facts task runs. It never enters process.env or the database.

import { GetParameterCommand, SSMClient, type GetParameterCommandOutput } from "@aws-sdk/client-ssm"
import { parseFactsKey } from "../factsForward"

/** Home region of the /obsidion/<tier>/ parameters (targets/<tier>.json), wherever the task runs. */
export const FACTS_KEY_SSM_REGION = "eu-west-2"

export function factsKeyParameter(tier: "dev" | "staging" | "prod"): string {
  return `/obsidion/${tier}/launch-campaign-facts/FACTS_UUID_KEY`
}

export interface SsmParameterClient {
  send(command: GetParameterCommand): Promise<GetParameterCommandOutput>
}

export async function loadFactsKeyFromSsm(
  tier: string | undefined,
  client: SsmParameterClient,
): Promise<string> {
  if (tier !== "dev" && tier !== "staging" && tier !== "prod") {
    throw new Error("CAMPAIGN_ENV must be dev, staging, or prod")
  }
  const name = factsKeyParameter(tier)
  let output: GetParameterCommandOutput
  try {
    output = await client.send(new GetParameterCommand({ Name: name, WithDecryption: true }))
  } catch (error) {
    const reason = error instanceof Error ? error.name : "unknown error"
    throw new Error(`facts key ${name} could not be read (${reason}); nothing was sent`, {
      cause: error,
    })
  }
  if (output.Parameter?.Type !== "SecureString") {
    throw new Error(`facts key ${name} must be a SecureString; nothing was sent`)
  }
  return parseFactsKey(output.Parameter.Value, name)
}

export async function readDeployedFactsKey(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const client = new SSMClient({ region: FACTS_KEY_SSM_REGION })
  try {
    return await loadFactsKeyFromSsm(env.CAMPAIGN_ENV?.trim(), client)
  } finally {
    client.destroy()
  }
}
