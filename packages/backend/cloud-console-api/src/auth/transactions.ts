import { createHash } from "node:crypto"
import { DynamoDBClient, PutItemCommand } from "@aws-sdk/client-dynamodb"

export interface TransactionStore {
  consume(state: string, expiresAt: number): Promise<boolean>
}
export class DynamoTransactionStore implements TransactionStore {
  constructor(private readonly client: DynamoDBClient, private readonly tableName: string) {}
  async consume(state: string, expiresAt: number): Promise<boolean> {
    try {
      await this.client.send(
        new PutItemCommand({
          TableName: this.tableName,
          Item: {
            id: { S: createHash("sha256").update(state).digest("hex") },
            expiresAt: { N: String(expiresAt) },
          },
          ConditionExpression: "attribute_not_exists(id)",
        }),
      )
      return true
    } catch (error) {
      if ((error as { name?: string }).name === "ConditionalCheckFailedException") return false
      throw error
    }
  }
}
