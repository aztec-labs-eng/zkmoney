import assert from "node:assert/strict"
import { test } from "node:test"
import { playwrightResults, vitestResults } from "../src/results.mjs"

test("a Playwright report names each test by its describe titles and repository path", () => {
  const report = {
    config: { rootDir: "/repo/packages/web-wallet/e2e" },
    suites: [
      {
        title: "onboarding/claim.spec.ts",
        file: "onboarding/claim.spec.ts",
        specs: [],
        suites: [
          {
            title: "claim",
            file: "onboarding/claim.spec.ts",
            specs: [
              {
                title: "claims a tag",
                file: "onboarding/claim.spec.ts",
                tests: [
                  {
                    status: "unexpected",
                    results: [
                      {
                        status: "failed",
                        errors: [{ message: "\u001b[31mTimeoutError\u001b[39m" }],
                      },
                    ],
                  },
                ],
              },
              { title: "skips", file: "onboarding/claim.spec.ts", tests: [{ status: "skipped" }] },
              { title: "shows", file: "onboarding/claim.spec.ts", tests: [{ status: "expected" }] },
            ],
          },
        ],
      },
    ],
    errors: [{ message: "globalSetup failed" }],
  }
  assert.deepEqual(playwrightResults(report, "/repo"), {
    failed: [
      {
        file: "packages/web-wallet/e2e/onboarding/claim.spec.ts",
        name: "claim > claims a tag",
        evidence: "TimeoutError",
      },
      { file: null, name: "(run)", evidence: "globalSetup failed" },
    ],
    passed: [{ file: "packages/web-wallet/e2e/onboarding/claim.spec.ts", name: "claim > shows" }],
  })
})

test("a Vitest file that fails outside its test cases is one failure of the file", () => {
  const report = {
    testResults: [
      {
        name: "/repo/packages/sdk/test/a.sandbox.test.ts",
        status: "failed",
        message: "beforeAll timed out",
        assertionResults: [{ ancestorTitles: ["a"], title: "b", status: "skipped" }],
      },
    ],
  }
  assert.deepEqual(vitestResults(report, "/repo").failed, [
    {
      file: "packages/sdk/test/a.sandbox.test.ts",
      name: "(file)",
      evidence: "beforeAll timed out",
    },
  ])
})
