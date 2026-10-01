import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { githubEnvironment } from "../scripts/aws-profile"
import {
  assertBuiltFor,
  cacheControl,
  contentType,
  planPublish,
  previewKeyPrefix,
} from "../scripts/lib/frontend-publish"

describe("github environment names", () => {
  it("maps the prod slot to the environment GitHub calls production", () => {
    expect(githubEnvironment("dev")).toBe("launch-campaign-dev")
    expect(githubEnvironment("staging")).toBe("launch-campaign-staging")
    expect(githubEnvironment("prod")).toBe("launch-campaign-production")
  })
})

describe("frontend publish plan", () => {
  it("types what S3 would otherwise leave as octet-stream", () => {
    expect(contentType("index.html")).toBe("text/html; charset=utf-8")
    expect(contentType("assets/index-abc.js")).toBe("text/javascript; charset=utf-8")
    expect(contentType("assets/acvm_js_bg-xyz.wasm")).toBe("application/wasm")
    expect(contentType("og.png")).toBe("image/png")
    expect(contentType("assets/Inter.woff2")).toBe("font/woff2")
    expect(contentType("mystery.bin")).toBe("application/octet-stream")
  })

  it("caches hashed assets forever and the unhashed root never", () => {
    expect(cacheControl("assets/index-abc.js")).toBe("public, max-age=31536000, immutable")
    expect(cacheControl("assets/acvm_js_bg-xyz.wasm")).toBe("public, max-age=31536000, immutable")
    expect(cacheControl("index.html")).toBe("no-cache, no-store, must-revalidate")
    expect(cacheControl("push-sw.js")).toBe("no-cache, must-revalidate")
    expect(cacheControl("og.png")).toBe("no-cache, must-revalidate")
    expect(cacheControl("eligibility/0xabc.bin")).toBe("public, max-age=31536000, immutable")
  })

  it("maps only staging PR handles into the preview prefix", () => {
    expect(previewKeyPrefix(undefined, "staging")).toBe("")
    expect(previewKeyPrefix("pr-1482", "staging")).toBe("previews/pr-1482/")
    expect(() => previewKeyPrefix("pr-1482", "prod")).toThrow(/staging-only/)
    expect(() => previewKeyPrefix("../../root", "staging")).toThrow(/pr-<number>/)
  })

  it("maps prod-backed previews — prod bundles, launch-pr handles — into the campaign subtree", () => {
    expect(previewKeyPrefix("launch-pr-1482", "prod", true)).toBe(
      "campaign/previews/launch-pr-1482/",
    )
    expect(() => previewKeyPrefix("launch-pr-1482", "staging", true)).toThrow(
      /publish them as prod/,
    )
    expect(() => previewKeyPrefix("pr-1482", "prod", true)).toThrow(/launch-pr-<number>/)
    expect(() => previewKeyPrefix("launch-pr-1482", "staging")).toThrow(/pr-<number>/)
    expect(() => previewKeyPrefix(undefined, "prod", true)).toThrow(/needs a preview handle/)
  })

  it("uploads assets, then the root, then index.html alone, and invalidates only the root", () => {
    const plan = planPublish(["index.html", "push-sw.js", "assets/b.js", "og.png", "assets/a.wasm"])
    expect(plan.phases).toEqual([
      ["assets/a.wasm", "assets/b.js"],
      ["og.png", "push-sw.js"],
      ["index.html"],
    ])
    expect(plan.invalidations).toEqual(["/", "/index.html", "/og.png", "/push-sw.js"])
  })

  it("refuses a bundle without index.html", () => {
    expect(() => planPublish(["assets/a.js"])).toThrow(/index\.html/)
  })

  it("refuses an index.html built for another origin", () => {
    const local = '<meta property="og:url" content="http://localhost:3000/" />'
    const staging = '<meta property="og:url" content="https://launch.staging.zk.money/" />'
    expect(() => assertBuiltFor(local, "https://launch.staging.zk.money", "staging")).toThrow(
      /build:frontend staging/,
    )
    expect(() =>
      assertBuiltFor(staging, "https://launch.staging.zk.money/", "staging"),
    ).not.toThrow()
    expect(() => assertBuiltFor(local, undefined, "staging")).not.toThrow()
  })
})

describe("frontend metrics targeting", () => {
  it.each(["dev", "staging", "prod"])(
    "builds %s with its metrics and passkey targets despite ambient overrides",
    (tier) => {
      const dir = mkdtempSync(join(tmpdir(), "campaign-build-"))
      try {
        writeFileSync(
          join(dir, "gh"),
          `#!/bin/sh\nprintf '[{"name":"VITE_METRICS_ENVIRONMENT","value":"incorrect"},{"name":"VITE_PASSKEY_ENVIRONMENT","value":"incorrect"}]'\n`,
          { mode: 0o755 },
        )
        writeFileSync(
          join(dir, "pnpm"),
          '#!/bin/sh\nprintf "METRICS=%s PASSKEY=%s" "$VITE_METRICS_ENVIRONMENT" "$VITE_PASSKEY_ENVIRONMENT"\n',
          { mode: 0o755 },
        )
        const result = spawnSync(
          process.execPath,
          ["--import", "tsx", "scripts/build-frontend.ts", tier],
          {
            encoding: "utf8",
            env: {
              ...process.env,
              PATH: `${dir}:${process.env.PATH}`,
              VITE_METRICS_ENVIRONMENT: "incorrect",
              VITE_PASSKEY_ENVIRONMENT: "incorrect",
            },
          },
        )
        expect(result.status, result.stderr).toBe(0)
        const environment = tier === "prod" ? "production" : tier
        expect(result.stdout).toContain(`METRICS=${environment} PASSKEY=${environment}`)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )

  it.each([
    { tier: "dev", previewArgs: [] },
    { tier: "staging", previewArgs: [] },
    { tier: "prod", previewArgs: [] },
    { tier: "staging", previewArgs: ["--preview", "pr-1472"] },
  ])(
    "refuses a wrong-environment $tier artifact with $previewArgs before AWS access even with the origin check skipped",
    ({ tier, previewArgs }) => {
      const dir = mkdtempSync(join(tmpdir(), "campaign-publish-"))
      try {
        writeFileSync(
          join(dir, "metrics-target.json"),
          JSON.stringify({
            version: 1,
            app: "campaign",
            environment: tier === "prod" ? "staging" : "production",
            analyticsUrl: "https://wallet.zk.money/svc/usage",
          }),
        )
        const result = spawnSync(
          process.execPath,
          [
            "--import",
            "tsx",
            "scripts/publish-frontend.ts",
            tier,
            dir,
            "--no-origin-check",
            "--dry-run",
            ...previewArgs,
          ],
          {
            encoding: "utf8",
            timeout: 10000,
            env: { ...process.env, AWS_EC2_METADATA_DISABLED: "true" },
          },
        )
        expect(result.status).toBe(1)
        expect(result.stderr).toContain(
          `Metrics artifact must target ${tier === "prod" ? "production" : tier}`,
        )
        expect(result.stdout).not.toContain("aws credentials")
        expect(result.stdout).not.toContain("aws profile")
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )
})
