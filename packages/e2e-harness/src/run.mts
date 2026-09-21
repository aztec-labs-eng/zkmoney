import { loadRunConfig } from "./run/config.js"
import { runSharedE2E } from "./run/orchestration.js"

try {
  const config = loadRunConfig(process.argv.slice(2), process.env)
  process.exitCode = await runSharedE2E(config)
} catch (error) {
  console.error(error)
  process.exitCode = 1
}
