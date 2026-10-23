export function installationScope(): string | undefined {
  const installation = process.env.TARGET_INSTALLATION
  if (!installation) return undefined
  if (
    !/^[a-z][a-z0-9-]{0,19}$/.test(installation) ||
    process.env.TARGET_PROFILE_PREFIX !== `playground-${installation}`
  ) {
    throw new Error("Incomplete installation namespace")
  }
  return `playground-${installation}`
}

export function deploymentSlotSeed(version: string): string {
  const scope = installationScope()
  return `obsidion-deploy-slot:${scope ? `${scope}:` : ""}${version}`
}
