/** The GitHub REST calls flake triage makes, with the workflow's GITHUB_TOKEN. */
export function githubClient({ repository, token, api = "https://api.github.com" }) {
  async function call(method, path, body) {
    const response = await fetch(`${api}/repos/${repository}${path}`, {
      method,
      headers: {
        "Accept": "application/vnd.github+json",
        "Authorization": `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!response.ok) {
      const error = new Error(`${method} ${path}: ${response.status} ${await response.text()}`)
      error.status = response.status
      throw error
    }
    return response.status === 204 ? null : response.json()
  }
  async function all(path) {
    const items = []
    for (let page = 1; ; page++) {
      const batch = await call(
        "GET",
        `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`,
      )
      items.push(...batch)
      if (batch.length < 100) return items
    }
  }
  return {
    openIssues: async (label) =>
      (await all(`/issues?state=open&labels=${label}`)).filter((issue) => !issue.pull_request),
    comments: (issue) => all(`/issues/${issue}/comments`),
    addLabels: (issue, labels) => call("POST", `/issues/${issue}/labels`, { labels }),
    async close(issue, reason) {
      await call("POST", `/issues/${issue}/comments`, { body: reason })
      return call("PATCH", `/issues/${issue}`, { state: "closed", state_reason: "not_planned" })
    },
    async createIssue({ title, body, labels, assignees }) {
      try {
        return await call("POST", "/issues", { title, body, labels, assignees })
      } catch (error) {
        // GitHub rejects an assignee without access to the repository; keep the issue.
        if (error.status !== 422 || assignees.length === 0) throw error
        return call("POST", "/issues", { title, body, labels })
      }
    },
    comment: (issue, body) => call("POST", `/issues/${issue}/comments`, { body }),
    dispatch: (workflow, ref, inputs) =>
      call("POST", `/actions/workflows/${workflow}/dispatches`, { ref, inputs }),
  }
}
