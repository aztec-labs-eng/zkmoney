// `pnpm push:broadcast -- --title "..." --ids 501,502 | --handles alice,bob [--body ...] [--url /]`
//
// Broadcasts a web push notification to a set of users: records one push_notification row per
// target subscription, then dispatches. With PUSH_SQS_QUEUE_URL set (staging/production, or dev
// opting in) the rows are enqueued to SQS and `pnpm push:worker` delivers them; without it the
// sends run directly and this blocks until every one settles. A later authenticated backend
// endpoint (api.zk.money/campaign/push) will reuse the same domain functions for console/
// automation-triggered broadcasts.
import { parseArgs } from "node:util"
import { closeDb, createDb } from "../src/api/db"
import { loadDbEnv, loadPushEnv } from "../src/api/env"
import {
  createNotifications,
  listSubscriptionsForUsers,
  normalizeHandle,
  resolveUsers,
} from "../src/api/push"
import { dispatchNotifications } from "../src/api/push-dispatch"
import { sitePath } from "../lib/sitePath"

for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file)
  } catch {
    // optional
  }
}

const argv = process.argv.slice(2)
if (argv[0] === "--") argv.shift()

const { values } = parseArgs({
  args: argv,
  options: {
    ids: { type: "string" },
    handles: { type: "string" },
    title: { type: "string" },
    body: { type: "string", default: "" },
    url: { type: "string", default: sitePath("/") },
  },
})

const split = (v: string | undefined) =>
  v
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean) ?? []
const ids = split(values.ids)
const handles = split(values.handles)

if (!values.title || (ids.length === 0 && handles.length === 0)) {
  console.error(
    'usage: pnpm push:broadcast -- --title "..." [--body "..."] [--url /] --ids 501,502 | --handles alice,bob',
  )
  process.exit(1)
}

const db = await createDb(loadDbEnv())
try {
  const users = await resolveUsers(db, { ids, handles })
  const matchedIds = new Set(users.map((u) => u.id))
  const matchedHandles = new Set(users.map((u) => u.handle?.toLowerCase()))
  for (const id of ids) {
    if (!matchedIds.has(id)) console.warn(`no user with id ${id}`)
  }
  for (const handle of handles) {
    if (!matchedHandles.has(normalizeHandle(handle))) console.warn(`no user with handle ${handle}`)
  }

  const subscriptions = await listSubscriptionsForUsers(
    db,
    users.map((u) => u.id),
  )
  console.log(`${users.length} users matched, ${subscriptions.length} push subscriptions`)
  if (subscriptions.length === 0) process.exit(0)

  const notificationIds = await createNotifications(db, subscriptions, {
    title: values.title,
    body: values.body,
    url: values.url,
  })
  const totals = await dispatchNotifications(db, loadPushEnv(), notificationIds)
  if (totals.queued > 0) {
    console.log(`queued ${totals.queued} notifications to SQS (pnpm push:worker delivers)`)
  } else {
    console.log(
      `sent ${totals.sent}, failed ${totals.failed}, transient (left queued) ${totals.retry}, skipped ${totals.skipped}`,
    )
    if (totals.failed > 0 || totals.retry > 0) process.exitCode = 1
  }
} finally {
  await closeDb(db)
}
