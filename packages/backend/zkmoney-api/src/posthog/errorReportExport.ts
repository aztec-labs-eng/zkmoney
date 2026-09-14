import { z } from "zod"

export type ReportEnvironment = "staging" | "production"

export interface StoredErrorReport {
  posthog_uuid: string
  created_at: Date
  report_environment: ReportEnvironment
  title: string
  message: string
  detail: string | null
  context: string | null
  platform: string | null
  app_version: string | null
}

const contexts = new Set([
  "action",
  "unhandled",
  "pxe:boot",
  "migration:intra-rollup",
  "admission:verify",
  "contact:send",
  "contact:request",
  "contact:request-cancel",
  "contact:rename",
  "contact:request-compose",
  "contacts:add",
  "contacts:connect-preview",
  "contacts:connect-confirm",
  "deposit:facts",
  "deposit:resolve",
  "deposit:confirm",
  "deposit:send",
  "deposit:sweep",
  "deposit:recovery",
  "registration:sweep",
  "registration:deposit",
  "registration:fund",
  "identity:unlock",
  "identity:choose-passkey",
  "identity:logout",
  "onboarding:sign-out",
  "enter",
  "withdraw:submit",
  "withdrawal:finalize",
  "withdrawal:swap",
  "withdrawal:recovery",
  "l1-wallet:network-switch",
  "l1-wallet:account-switch",
  "paylink:create",
  "paylink:claim",
  "paylink:claim-l1",
  "paylink:reclaim",
  "paylink:cancel",
  "paylink:status",
  "request-link:create",
  "paylink:pot-create",
  "paylink:pot-invite",
  "paylink:pot-join",
  "paylink:pot-decline",
  "paylink:split-fund",
  "paylink:split-sign",
  "paylink:split-execute",
  "paylink:split-claim",
  "paylink:split-reclaim",
  "group:create",
  "group:add-expense",
  "group:void-expense",
  "group:settle-propose",
  "group:settle-pay",
  "campaign:reserve",
  "campaign:eligibility",
  "campaign:queue",
  "campaign:push",
])
const titles = new Set([
  "Unexpected error",
  "Finalization failed",
  "Couldn't verify your waitlist status",
  "PXE failed to start",
  "Sweep failed",
  "Swap failed",
  "Recovery failed",
  "Reserve failed",
  "Eligibility claim failed",
  "Saving contact email failed",
  "Push subscription failed",
])
const platformSchema = z.enum(["web", "ios", "android", "desktop", "campaign-web"])
const versionSchema = z
  .string()
  .regex(/^(?:1|dev|[a-f0-9]{40}|\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc)\.\d{1,4})?)$/)
const errorTypes =
  /^(Error|TypeError|RangeError|ReferenceError|SyntaxError|URIError|EvalError|DOMException|AbortError|TimeoutError|QuotaExceededError)(?::|$)/
const categories = [
  [/\b(timeout|timed out)\b/i, "timeout", "An operation timed out."],
  [
    /\b(failed to fetch|network error|network request failed|connection refused)\b/i,
    "network",
    "A network request failed.",
  ],
  [
    /\b(insufficient funds|insufficient balance)\b/i,
    "balance",
    "The available balance was insufficient.",
  ],
  [
    /\b(user rejected|user denied|cancelled|canceled)\b/i,
    "cancelled",
    "The operation was cancelled.",
  ],
  [
    /\b(quota exceeded|QuotaExceededError|disk full)\b/i,
    "storage",
    "Storage capacity was exceeded.",
  ],
  [
    /\b(proving failed|proof generation failed|simulation failed)\b/i,
    "proving",
    "Simulation or proving failed.",
  ],
] as const

// Unrecognized source names become a fixed label; URLs, functions and messages are omitted.
const sourceNames = new Set([
  "errorModal.ts",
  "shareErrorReport.ts",
  "PxeBoot.tsx",
  "DepositScreen.tsx",
  "NewLinkScreen.tsx",
  "ContactPayScreen.tsx",
  "WithdrawToWalletModal.tsx",
  "useClaimLinkFlow.tsx",
  "sponsoredPaylink.ts",
  "ContractService.ts",
  "TokenService.ts",
  "PaylinkService.ts",
])

export function exportErrorReport(row: StoredErrorReport) {
  const uuid = z.uuid().parse(row.posthog_uuid)
  const timestamp = row.created_at.toISOString()
  const environment = z.enum(["staging", "production"]).parse(row.report_environment)
  const text = `${row.message}\n${row.detail ?? ""}`
  const category = categories.find(([pattern]) => pattern.test(text))
  const errorType = row.detail?.match(errorTypes)?.[1] ?? "Unknown"
  const frames: string[] = []
  for (const line of (row.detail ?? "").split("\n").slice(0, 30)) {
    const match = line.match(
      /(?:^|[/\\( ])([A-Za-z0-9_.-]+\.(?:tsx?|jsx?)):(\d{1,7}):(\d{1,7})\)?$/,
    )
    if (match)
      frames.push(
        `${sourceNames.has(match[1]) ? match[1] : "JavaScript"}:${Number(match[2])}:${Number(
          match[3],
        )}`,
      )
    if (frames.length === 10) break
  }
  return {
    uuid,
    event: "error_reported" as const,
    distinct_id: `error-report:${uuid}`,
    timestamp,
    properties: {
      report_id: uuid,
      reported_at: timestamp,
      metrics_environment: environment,
      export_version: 1,
      platform: platformSchema.safeParse(row.platform).data ?? "unknown",
      app_version: versionSchema.safeParse(row.app_version).data ?? "unknown",
      context: row.context && contexts.has(row.context) ? row.context : "unknown",
      title: titles.has(row.title) ? row.title : "Reported error",
      message: category?.[2] ?? "Unclassified error; original text omitted.",
      error_category: category?.[1] ?? "unknown",
      error_type: errorType,
      diagnostic_detail: [
        `Error type: ${errorType}`,
        ...frames,
        "Other diagnostic content omitted.",
      ].join("\n"),
      diagnostic_policy: "allowlist-v1",
      $process_person_profile: false,
      $process_person_profiles: false,
      $geoip_disable: true,
    },
  }
}

export type ExportedErrorReport = ReturnType<typeof exportErrorReport>
