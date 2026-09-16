import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { expect, it } from "vitest"
import { factsLambdaBuildOptions } from "../scripts/facts-lambda-build"

it("preserves real database and fetch error categories through production bundle options", async () => {
  const built = await build({
    ...factsLambdaBuildOptions,
    entryPoints: undefined,
    write: false,
    stdin: {
      contents: `
        import pg from "pg";
        import { factsErrorDetails } from "./src/api/aws/facts-errors";
        export const results = [
          factsErrorDetails(new pg.DatabaseError("private-database-message", 0, "error")),
          factsErrorDetails(new TypeError("private-fetch-message")),
        ];
      `,
      resolveDir: fileURLToPath(new URL("..", import.meta.url)),
      sourcefile: "facts-diagnostics-probe.ts",
      loader: "ts",
    },
  })
  const module = { exports: {} as { results: unknown[] } }
  new Function("require", "module", "exports", built.outputFiles[0].text)(
    createRequire(import.meta.url),
    module,
    module.exports,
  )
  expect(module.exports.results).toEqual([
    { errorType: "DatabaseError", reason: "operation-failed" },
    { errorType: "TypeError", reason: "operation-failed" },
  ])
  expect(JSON.stringify(module.exports.results)).not.toContain("private-")
})
