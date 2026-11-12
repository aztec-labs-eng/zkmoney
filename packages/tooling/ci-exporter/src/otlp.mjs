// OTLP/HTTP JSON encoding for log records, and the collector's response check.
// https://opentelemetry.io/docs/specs/otlp/#otlphttp

const attr = (key, value) => ({ key, value: { stringValue: String(value) } })

/**
 * Encodes records as one OTLP logs request. The body is the record as JSON. A run or job record
 * carries `time`, the run's completion, and no observed timestamp, so a re-sent record repeats the
 * same line and timestamp and Loki can drop it as a duplicate. A cache sample carries its
 * `observed_at`, and a merged PR its `merged_at`. Run, job and cache records share one Loki stream,
 * and Loki refuses a line more than an hour older than the stream's newest, so a job's own
 * completion time would drop the early jobs of a long run. `service` and `environment` are Loki
 * stream labels, so a caller that sets either one writes to a stream of its own.
 */
export function encodeLogs(
  records,
  { repo, project, time, service = "ci-exporter", environment = "ci" },
) {
  return {
    resourceLogs: [
      {
        resource: {
          attributes: [
            attr("project", project),
            attr("service.name", service),
            attr("deployment.environment.name", environment),
            attr("vcs.repository.name", repo),
          ],
        },
        scopeLogs: [
          {
            scope: { name: "@obsidion/ci-exporter" },
            logRecords: records.map((r) => ({
              timeUnixNano: `${Date.parse(r.observed_at ?? r.merged_at ?? time)}000000`,
              severityNumber: 9,
              severityText: "INFO",
              body: { stringValue: JSON.stringify(r) },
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
