import { DynamoDBClient } from "@aws-sdk/client-dynamodb"
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb"
import { requireEnv } from "../utils/constants.js"

// STORE_ERROR = store unreachable/failed. Callers fail-open on a clean null/empty result, fail-closed on STORE_ERROR.
export type StoreError = {
  code: "STORE_ERROR"
  message: string
  cause?: unknown
}

// Table names + region come from env so the same code addresses per-env (dev/staging) tables.
export const committedTableName = (): string => requireEnv("JWK_COMMITTED_TABLE")
export const probeStateTableName = (): string => requireEnv("JWK_PROBE_STATE_TABLE")

let docClient: DynamoDBDocumentClient | null = null

export function getDocClient(): DynamoDBDocumentClient {
  if (!docClient) {
    const base = new DynamoDBClient({ region: process.env.AWS_REGION ?? "eu-west-2" })
    docClient = DynamoDBDocumentClient.from(base, {
      marshallOptions: { removeUndefinedValues: true },
    })
  }
  return docClient
}
