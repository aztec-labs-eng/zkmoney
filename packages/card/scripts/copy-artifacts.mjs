// The compiler does not emit JSON that only a dynamic import names, so copy the contract artifacts to dist.
import { cpSync, mkdirSync } from "node:fs"

mkdirSync("dist/artifacts", { recursive: true })
cpSync("src/artifacts", "dist/artifacts", { recursive: true })
