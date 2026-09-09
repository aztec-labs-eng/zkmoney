/**
 * The service's whole logging surface, and the reason it is this small.
 *
 * Nothing about a message may be logged, at any level: no body, no subject, no address, no header,
 * no reference, no amount, and no fragment of any of them. A prover holds a customer's mail in
 * memory for the length of one request and must leave no trace of it behind. Operational logs carry
 * an event name and scalar fields an operator can act on — a status, a duration, a refusal reason.
 *
 * `test/noContentLogging.test.ts` enforces this twice: it greps every console call in this package
 * for payload-shaped identifiers, and it drives a real request with the console captured and
 * asserts no line contains any part of the message. A new log line that reaches for the payload
 * fails a test rather than shipping.
 */

/** Scalars only. An object here would be a route for content to arrive by accident. */
export type LogFields = Record<string, string | number | boolean>

const render = (fields?: LogFields): string =>
  fields
    ? Object.entries(fields)
        .map(([k, v]) => `${k}=${v}`)
        .join(" ")
    : ""

export function log(event: string, fields?: LogFields): void {
  console.log(`[invoice-prover] ${event} ${render(fields)}`.trimEnd())
}
