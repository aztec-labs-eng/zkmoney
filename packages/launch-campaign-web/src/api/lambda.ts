// AWS Lambda entry for the whole backend: hono/aws-lambda translates API Gateway HTTP API
// (payload v2) events to fetch Requests for the shared app. Bundle with `pnpm build:api-lambda`;
// iac/launch-campaign/api.tf deploys it behind the HTTP API's $default route. The non-HTTP event
// shapes are our own async self-invocation for off-request work (aws/background.ts) and the
// operator tasks (aws/db-admin.ts).

import { handle } from "hono/aws-lambda"
import { createApiApp } from "./app"
import { isBackgroundInvoke, runBackgroundTask } from "./aws/background"
import { getLambdaServerContext } from "./aws/context"
import { isDbAdminInvoke, runDbAdminTask } from "./aws/db-admin"
import { isReminderSweepInvoke, runReminderSweep } from "./reminder-sweep"

type HttpHandler = ReturnType<typeof handle>

let httpHandlerPromise: Promise<HttpHandler> | undefined

function getHttpHandler(): Promise<HttpHandler> {
  return (httpHandlerPromise ??= getLambdaServerContext()
    .then(({ auth, db, campaign }) => handle(createApiApp(auth, db, campaign)))
    .catch((error: unknown) => {
      // A cached rejection would fail every later request in this warm environment; drop it so
      // the next request retries a transient bootstrap failure.
      httpHandlerPromise = undefined
      throw error
    }))
}

export async function handler(
  event: unknown,
  context?: Parameters<HttpHandler>[1],
): Promise<unknown> {
  if (isBackgroundInvoke(event)) {
    await runBackgroundTask(await getLambdaServerContext(), event)
    return { ok: true }
  }
  if (isReminderSweepInvoke(event)) {
    const summary = await runReminderSweep(await getLambdaServerContext())
    return { ok: true, ...summary }
  }
  // Standalone on purpose: operator tasks need only DATABASE_URL, never the server context.
  if (isDbAdminInvoke(event)) return runDbAdminTask(event)
  const httpHandler = await getHttpHandler()
  return httpHandler(event as Parameters<HttpHandler>[0], context)
}
