import { DynamoDBClient } from "@aws-sdk/client-dynamodb"
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb"

// STORE_ERROR = store unreachable/failed. Callers fail-open on a clean null/empty result, fail-closed on STORE_ERROR.
export type StoreError = {
  code: "STORE_ERROR"
  message: string
  cause?: unknown
}

// Table names + region come from env so the same code addresses per-env (dev/staging) tables.
export function committedTableName(): string {
  const name = process.env.JWK_COMMITTED_TABLE
  if (!name) throw new Error("JWK_COMMITTED_TABLE is not set")
  return name
}

export function probeStateTableName(): string {
  const name = process.env.JWK_PROBE_STATE_TABLE
  if (!name) throw new Error("JWK_PROBE_STATE_TABLE is not set")
  return name
}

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
