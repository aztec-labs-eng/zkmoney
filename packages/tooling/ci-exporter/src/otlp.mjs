// OTLP/HTTP JSON encoding for log records, and the collector's response check.
// https://opentelemetry.io/docs/specs/otlp/#otlphttp

const attr = (key, value) => ({ key, value: { stringValue: String(value) } })

/** Attributes small enough to index on. Everything else stays in the JSON body. */
const INDEXED = ["event", "workflow", "conclusion", "branch_class", "runner_class"]

/**
 * Encodes records as one OTLP logs request. The body is the record as JSON and the timestamp is
 * its completion time, with no observed timestamp, so a re-sent record repeats the same line and
 * timestamp and Loki can drop it as a duplicate.
 */
export function encodeLogs(records, { repo, project }) {
  return {
    resourceLogs: [
      {
        resource: {
          attributes: [
            attr("project", project),
            attr("service.name", "ci-exporter"),
            attr("deployment.environment.name", "ci"),
            attr("vcs.repository.name", repo),
          ],
        },
        scopeLogs: [
          {
            scope: { name: "@obsidion/ci-exporter" },
            logRecords: records.map((r) => ({
              timeUnixNano: `${Date.parse(String(r.completed_at ?? r.observed_at))}000000`,
              severityNumber: 9,
              severityText: "INFO",
              body: { stringValue: JSON.stringify(r) },
              attributes: INDEXED.filter((k) => r[k] != null).map((k) => attr(`ci.${k}`, r[k])),
            })),
          },
        ],
      },
    ],
  }
}

/**
 * Throws unless the collector accepted every record. A 2xx response can still report rejected
 * records through `partialSuccess`.
 */
export function checkResponse(status, text) {
  if (status < 200 || status > 299)
    throw new Error(`collector answered ${status}: ${text.slice(0, 500)}`)
  if (!text.trim()) return
  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error(
      `collector answered ${status} with a body that is not JSON: ${text.slice(0, 200)}`,
    )
  }
  const rejected = Number(body?.partialSuccess?.rejectedLogRecords ?? 0)
  if (rejected > 0) {
    throw new Error(
      `collector rejected ${rejected} records: ${body.partialSuccess.errorMessage ?? ""}`,
    )
  }
}
