/** Maps the deployment tier to its report and metrics environment. Local dev shares staging. */
export function metricsEnvironment(env: NodeJS.ProcessEnv = process.env): "staging" | "production" {
  const tier = env.OBSIDION_TIER ?? "dev"
  if (!["dev", "staging", "prod", "playground"].includes(tier)) {
    throw new Error("OBSIDION_TIER must be dev, staging, prod, or playground")
  }
  return tier === "prod" ? "production" : "staging"
}
