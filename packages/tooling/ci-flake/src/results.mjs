import { isAbsolute, relative, resolve } from "node:path"
import { stripAnsi } from "./patterns.mjs"

const EXCERPT_CHARS = 4000

export function excerpt(text) {
  const plain = stripAnsi(text ?? "").trim()
  return plain.length > EXCERPT_CHARS ? `${plain.slice(0, EXCERPT_CHARS)}\n…` : plain
}

const repoPath = (root, file) => (file && isAbsolute(file) ? relative(root, file) : file ?? null)

/** Failed and passed test cases from a Vitest JSON report. */
export function vitestResults(report, root) {
  const failed = []
  const passed = []
  for (const file of report.testResults ?? []) {
    const path = repoPath(root, file.name)
    const cases = file.assertionResults ?? []
    for (const test of cases) {
      const name = [...(test.ancestorTitles ?? []), test.title].join(" > ")
      if (test.status === "failed")
        failed.push({
          file: path,
          name,
          evidence: excerpt((test.failureMessages ?? []).join("\n")),
        })
      else if (test.status === "passed") passed.push({ file: path, name })
    }
    // A file that fails outside a test case, for example in a hook or at import, has no failed case.
    if (file.status === "failed" && !cases.some((test) => test.status === "failed"))
      failed.push({ file: path, name: "(file)", evidence: excerpt(file.message) })
  }
  return { failed, passed }
}

/** Failed and passed test cases from a Playwright JSON report. */
export function playwrightResults(report, root) {
  const failed = []
  const passed = []
  // Spec files are relative to the config's rootDir, which is the test directory.
  const testDir = report.config?.rootDir ?? root
  const walk = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      const file = repoPath(root, resolve(testDir, spec.file ?? suite.file))
      const name = [...titles, spec.title].join(" > ")
      for (const test of spec.tests ?? []) {
        if (test.status === "unexpected") {
          const errors = (test.results ?? []).flatMap((result) =>
            result.errors?.length ? result.errors : result.error ? [result.error] : [],
          )
          failed.push({ file, name, evidence: excerpt(errors.map((e) => e.message).join("\n")) })
        } else if (test.status === "expected" || test.status === "flaky")
          passed.push({ file, name })
      }
    }
    for (const child of suite.suites ?? []) walk(child, [...titles, child.title])
  }
  // The top-level suite of each file is titled with the file path, which the id already carries.
  for (const suite of report.suites ?? []) walk(suite, [])
  for (const error of report.errors ?? [])
    failed.push({ file: null, name: "(run)", evidence: excerpt(error.message) })
  return { failed, passed }
}
