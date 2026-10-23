export function deploymentScope(): string | undefined {
  const deployment = process.env.TARGET_DEPLOYMENT
  if (!deployment) return undefined
  if (
    !/^[a-z]([a-z0-9-]{0,6}[a-z0-9])?$/.test(deployment) ||
    process.env.TARGET_PROFILE_PREFIX !== `plyg-${deployment}`
  ) {
    throw new Error("Incomplete deployment namespace")
  }
  return `plyg-${deployment}`
}

export function deploymentSlotSeed(version: string): string {
  const scope = deploymentScope()
  return `obsidion-deploy-slot:${scope ? `${scope}:` : ""}${version}`
}
