import { DynamoDBClient } from "@aws-sdk/client-dynamodb"
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb"

// Shared error shape for all DynamoDB store clients. Callers MUST distinguish
// "no item" (a successful read that found nothing — modelled as a null/empty
// ok value) from "store down" (a STORE_ERROR) — the commit decision treats them
// very differently (B3).
export type StoreError = {
  code: "STORE_ERROR" | "VALIDATION_ERROR"
  message: string
  cause?: unknown
}

// Table names + region come from env so the same code addresses per-env tables
// (dev/staging isolation via name_prefix). NETWORK_KEY (read by callers) keys
// the rows within a table.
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
