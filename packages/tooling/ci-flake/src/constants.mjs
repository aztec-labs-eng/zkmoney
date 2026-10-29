import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..")
export const SCHEMA = "obsidion.flake-report"
export const VERSION = 1
