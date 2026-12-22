export function hasFlag(flag: string): boolean {
  return process.argv.includes(flag)
}

export function shouldProfile(): boolean {
  if (process.env.PROFILE === "true") {
    return true
  }

  if (hasFlag("--profile") || hasFlag("-p")) {
    return true
  }

  if (process.env.VITEST_PROFILE === "true" || process.env.NODE_ENV === "profile") {
    return true
  }

  return false
}

export function getFlagValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag)
  if (index === -1 || index === process.argv.length - 1) {
    return undefined
  }
  return process.argv[index + 1]
}

export function shouldBeVerbose(): boolean {
  return hasFlag("--verbose") || hasFlag("-v") || process.env.VITEST_VERBOSE === "true"
}

export function logAvailableFlags(): void {
  console.log("Available command line arguments:", process.argv)
  console.log("Environment variables:")
  console.log("  PROFILE:", process.env.PROFILE)
  console.log("  VITEST_PROFILE:", process.env.VITEST_PROFILE)
  console.log("  VITEST_VERBOSE:", process.env.VITEST_VERBOSE)
  console.log("  NODE_ENV:", process.env.NODE_ENV)
}
