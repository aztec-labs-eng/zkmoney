// Off-request work on Lambda: a floated promise freezes the moment the HTTP response returns, so
// the request instead dispatches an async (Event-type) self-invocation and the fresh invocation
// does the work with the same warm context. IAM: the function may only invoke itself.

import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda"
import type { ServerContext } from "../auth"
import { ensureOgImageNow, type BackgroundTasks, type SignedUpUser } from "../invites"

const TASK_KIND = "lcw.ensure-og-image"

export interface BackgroundInvokeEvent {
  lcwTask: typeof TASK_KIND
  user: SignedUpUser
  takeover?: boolean
}

/** Distinguishes our self-invocations from API Gateway events in the Lambda entry. */
export function isBackgroundInvoke(event: unknown): event is BackgroundInvokeEvent {
  return (
    typeof event === "object" &&
    event !== null &&
    (event as { lcwTask?: unknown }).lcwTask === TASK_KIND
  )
}

export function createLambdaBackgroundTasks(functionName: string): BackgroundTasks {
  const client = new LambdaClient({})
  return {
    async ensureOgImage(user, options) {
      const event: BackgroundInvokeEvent = { lcwTask: TASK_KIND, user, takeover: options?.takeover }
      await client.send(
        new InvokeCommand({
          FunctionName: functionName,
          InvocationType: "Event",
          Payload: JSON.stringify(event),
        }),
      )
    },
  }
}

export async function runBackgroundTask(
  context: ServerContext,
  event: BackgroundInvokeEvent,
): Promise<void> {
  await ensureOgImageNow(context.db, context.campaign.og, event.user, { takeover: event.takeover })
}
