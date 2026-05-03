/**
 * paylink-store Lambda handler — POST /paylink/store
 *
 * Replaces the express POST endpoint per dossier 04. Validates body against
 * the existing zod schema, writes one DynamoDB item with a TTL attribute set
 * `PAYLINK_TTL_DAYS` days into the future. Idempotent on hash (PutItem
 * overwrites).
 */

import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda"
import { DynamoDBClient } from "@aws-sdk/client-dynamodb"
import { DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb"

import { storePaylinkSchema } from "../validation/schemas.js"

const region = process.env.AWS_REGION ?? "us-east-1"
const table = process.env.PAYLINK_TABLE
if (!table) throw new Error("PAYLINK_TABLE env var is required")

const ttlDays = parseInt(process.env.PAYLINK_TTL_DAYS ?? "30", 10)

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region }))

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
  let body: unknown
  try {
    body = event.body ? JSON.parse(event.body) : null
  } catch {
    return json(400, { error: "invalid JSON" })
  }

  const parsed = storePaylinkSchema.safeParse(body)
  if (!parsed.success) {
    return json(400, { error: parsed.error.issues[0]?.message ?? "invalid body" })
  }

  const { hash, encryptedData } = parsed.data
  const now = Math.floor(Date.now() / 1000)
  const ttl = now + ttlDays * 86400

  try {
    await ddb.send(
      new PutCommand({
        TableName: table,
        Item: { hash, encryptedData, timestamp: now, ttl },
      }),
    )
    return json(200, { ok: true })
  } catch (err) {
    console.error("paylink-store error", { hash, err: err instanceof Error ? err.message : err })
    return json(500, { error: "internal" })
  }
}

function json(status: number, body: unknown): APIGatewayProxyResultV2 {
  return {
    statusCode: status,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }
}
