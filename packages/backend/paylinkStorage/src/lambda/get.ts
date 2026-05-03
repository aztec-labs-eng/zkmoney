/**
 * paylink-get Lambda handler — GET /paylink/{hash}
 *
 * Replaces the express GET endpoint per dossier 04. Pure compute + one
 * DynamoDB GetItem. No state outside DDB; cold start is just SDK init.
 */

import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda"
import { DynamoDBClient } from "@aws-sdk/client-dynamodb"
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb"

import { hashSchema } from "../validation/schemas.js"

const region = process.env.AWS_REGION ?? "us-east-1"
const table = process.env.PAYLINK_TABLE
if (!table) throw new Error("PAYLINK_TABLE env var is required")

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region }))

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
  const raw = event.pathParameters?.hash
  if (!raw) {
    return json(400, { error: "missing hash" })
  }

  const parsed = hashSchema.safeParse(raw)
  if (!parsed.success) {
    return json(400, { error: parsed.error.issues[0]?.message ?? "invalid hash" })
  }
  const hash = parsed.data

  try {
    const res = await ddb.send(new GetCommand({ TableName: table, Key: { hash } }))
    if (!res.Item) {
      return json(404, { error: "not found" })
    }
    // TTL check is belt-and-suspenders: DDB evicts within ~48h of the TTL,
    // so a recently-expired item could still be returned. Filter at read time.
    const now = Math.floor(Date.now() / 1000)
    if (typeof res.Item.ttl === "number" && res.Item.ttl <= now) {
      return json(404, { error: "not found" })
    }
    return json(200, { encryptedData: res.Item.encryptedData, timestamp: res.Item.timestamp })
  } catch (err) {
    console.error("paylink-get error", { hash, err: err instanceof Error ? err.message : err })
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
