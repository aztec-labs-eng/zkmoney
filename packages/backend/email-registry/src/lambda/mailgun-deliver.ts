/**
 * mailgun-deliver Lambda handler.
 *
 * SQS-driven Mailgun delivery. Replaces the synchronous Mailgun call inside
 * the email-registry HTTP request handler — failures now retry via SQS
 * visibility-timeout and DLQ after `max_receive_count` attempts.
 *
 * Message shape (JSON in SQS body):
 *   {
 *     paylinkId: string,
 *     to: string,
 *     subject: string,
 *     text?: string,
 *     html?: string,
 *     templateVars?: Record<string, unknown>,
 *   }
 *
 * The producer (email-registry HTTP handler) sets:
 *   MessageGroupId         = paylinkId      // ordering scope
 *   MessageDeduplicationId = sha256(body)   // implicit via content-based dedup
 *
 * SQS FIFO de-dups identical bodies within a 5-minute window; double-sends
 * (handler retry, race) become structurally impossible.
 */

import type { SQSEvent, SQSBatchResponse, SQSBatchItemFailure } from "aws-lambda"
import { SecretsManagerClient, GetSecretValueCommand } from "@aws-sdk/client-secrets-manager"

interface MailgunCreds {
  MAILGUN_API_KEY: string
  MAILGUN_DOMAIN: string
  MAILGUN_FROM: string
}

interface DeliveryMessage {
  paylinkId: string
  to: string
  subject: string
  text?: string
  html?: string
  templateVars?: Record<string, unknown>
}

const region = process.env.AWS_REGION ?? "us-east-1"
const secretArn = process.env.MAILGUN_SECRET_ARN

let credsCache: MailgunCreds | null = null

async function getCreds(): Promise<MailgunCreds> {
  if (credsCache) return credsCache
  if (!secretArn) throw new Error("MAILGUN_SECRET_ARN is required")

  const sm = new SecretsManagerClient({ region })
  const res = await sm.send(new GetSecretValueCommand({ SecretId: secretArn }))
  if (!res.SecretString) throw new Error("Mailgun secret has no SecretString")
  credsCache = JSON.parse(res.SecretString) as MailgunCreds
  return credsCache
}

async function sendOne(msg: DeliveryMessage, creds: MailgunCreds): Promise<void> {
  const form = new URLSearchParams()
  form.set("from", creds.MAILGUN_FROM)
  form.set("to", msg.to)
  form.set("subject", msg.subject)
  if (msg.text) form.set("text", msg.text)
  if (msg.html) form.set("html", msg.html)

  const url = `https://api.mailgun.net/v3/${creds.MAILGUN_DOMAIN}/messages`
  const auth = "Basic " + Buffer.from(`api:${creds.MAILGUN_API_KEY}`).toString("base64")

  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  })

  if (!res.ok) {
    const body = await res.text()
    throw new Error(`Mailgun ${res.status}: ${body}`)
  }
}

export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  const creds = await getCreds()
  const failures: SQSBatchItemFailure[] = []

  for (const record of event.Records) {
    try {
      const msg = JSON.parse(record.body) as DeliveryMessage
      await sendOne(msg, creds)
      console.log("delivered", { paylinkId: msg.paylinkId, to: msg.to })
    } catch (err) {
      console.error("delivery failed", {
        messageId: record.messageId,
        error: err instanceof Error ? err.message : String(err),
      })
      // ReportBatchItemFailures: only this message goes back to the queue;
      // the rest of the batch is treated as successful and deleted.
      failures.push({ itemIdentifier: record.messageId })
    }
  }

  return { batchItemFailures: failures }
}
