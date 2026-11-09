import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import type { ResolvedTarget } from "../target/resolve_target.ts"
import { resolveTarget } from "../target/resolve_target.ts"

export const root = resolve(import.meta.dirname, "../../../../..")
export type Parameters = Record<string, string>

/** Runs a playground command against `playground/<deployment>`, reporting failures without a trace. */
export function runPlaygroundCommand(selection: string | undefined, command: (target: ResolvedTarget) => void) {
  try {
    const target = resolveTarget(root, selection ?? "")
    if (!target.deployment) throw new Error("This command requires a playground deployment")
    command(target)
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Playground preparation failed")
    process.exitCode = 1
  }
}

export function aws(target: ResolvedTarget, service: string, operation: string, input: object, missing?: string): any {
  const directory = mkdtempSync(`${tmpdir()}/plyg-`)
  const file = `${directory}/request.json`
  try {
    writeFileSync(file, JSON.stringify(input), { mode: 0o600 })
    const result = spawnSync(
      "aws",
      [
        service,
        operation,
        "--region",
        target.awsRegion,
        "--cli-input-json",
        `file://${file}`,
        "--output",
        "json",
        "--no-paginate",
      ],
      { encoding: "utf8" },
    )
    if (result.status !== 0) {
      const code = /An error occurred \(([\w.-]+)\)/.exec(result.stderr ?? "")?.[1]
      if (missing && code === missing) return undefined
      throw new Error(`${service} ${operation} failed (${code ?? "AWS CLI error"})`)
    }
    return result.stdout.trim() ? JSON.parse(result.stdout) : {}
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

export function parameter(target: ResolvedTarget, name: string): string | undefined {
  return aws(target, "ssm", "get-parameter", { Name: name, WithDecryption: true }, "ParameterNotFound")?.Parameter.Value
}

export function parameters(target: ResolvedTarget, path: string): Parameters {
  const values: Parameters = {}
  let nextToken: string | undefined
  do {
    const result = aws(target, "ssm", "get-parameters-by-path", {
      Path: path,
      Recursive: true,
      WithDecryption: true,
      ...(nextToken ? { NextToken: nextToken } : {}),
    })
    for (const item of result.Parameters ?? []) values[item.Name.slice(path.length)] = item.Value
    nextToken = result.NextToken
  } while (nextToken)
  return values
}

export function put(target: ResolvedTarget, path: string, value: string, overwrite = true): void {
  aws(target, "ssm", "put-parameter", {
    Name: `${target.ssmPrefix}/${path}`,
    Type: "SecureString",
    Value: value,
    Overwrite: overwrite,
  })
}
