#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")

function run(command, args, cwd = root) {
  console.log(`> ${command} ${args.join(" ")}`)
  execFileSync(command, args, { cwd, stdio: "inherit" })
}

if (!existsSync(join(root, "node_modules/.bin/tsc"))) throw new Error("Run pnpm install before building the relayer")
if (!existsSync(join(root, "packages/contracts/src/artifacts"))) throw new Error("Run pnpm build-contracts before building the relayer")
// The relayer and its workspace dependencies. @obsidion/oxide-build builds the vendored Oxide packages, and
// @obsidion/l1-contracts compiles its Solidity with forge before it writes its ABIs.
run("pnpm", ["--filter", "@obsidion/oxide-relayer...", "--filter", "!@oxide/*", "-r", "--if-present", "run", "build"])
