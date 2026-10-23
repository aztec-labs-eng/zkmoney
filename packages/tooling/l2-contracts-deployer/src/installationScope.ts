export function installationScope(): string | undefined {
  const installation = process.env.TARGET_INSTALLATION
  if (!installation) return undefined
  if (
    !/^[a-z]([a-z0-9-]{0,6}[a-z0-9])?$/.test(installation) ||
    process.env.TARGET_PROFILE_PREFIX !== `plyg-${installation}`
  ) {
    throw new Error("Incomplete installation namespace")
  }
  return `plyg-${installation}`
}

export function deploymentSlotSeed(version: string): string {
  const scope = installationScope()
  return `obsidion-deploy-slot:${scope ? `${scope}:` : ""}${version}`
}
