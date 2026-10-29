// Every CI job has a hard timeout. The `ci-raise-timeout` label doubles it for one PR, so a slower
// suite is a choice a reviewer sees. A `ci-draft` dispatch carries no labels, so ci-draft.yml
// passes the label's state as the `raise_timeout` input.
export const RAISE_LABEL = "ci-raise-timeout"

/** Whether this run doubles its job timeouts. */
export async function raiseTimeout({ github, context }) {
  if (context.eventName === "workflow_dispatch") {
    return String(context.payload.inputs?.raise_timeout) === "true"
  }
  if (context.eventName !== "pull_request") return false
  // Read live, not from the payload: a re-run keeps the payload of the push that started it.
  const labels = await github.paginate(github.rest.issues.listLabelsOnIssue, {
    ...context.repo,
    issue_number: context.payload.pull_request.number,
    per_page: 100,
  })
  return labels.some(({ name }) => name === RAISE_LABEL)
}
