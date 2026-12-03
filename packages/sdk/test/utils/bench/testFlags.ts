/**
 * Utility functions for handling test command line flags
 */

/**
 * Check if a specific flag is present in the command line arguments
 * @param flag - The flag to check (e.g., '--profile', '-p')
 * @returns true if the flag is present
 */
export function hasFlag(flag: string): boolean {
  return process.argv.includes(flag)
}

/**
 * Check if the profile flag is present
 * Supports: --profile, -p, or PROFILE environment variable
 * @returns true if profile mode should be enabled
 */
export function shouldProfile(): boolean {
  // Check for environment variable first (most reliable with vitest)
  if (process.env.PROFILE === "true") {
    return true
  }

  // Check for command line flags (may not work in all vitest setups)
  if (hasFlag("--profile") || hasFlag("-p")) {
    return true
  }

  // Check for any other profile-related environment variables
  if (process.env.VITEST_PROFILE === "true" || process.env.NODE_ENV === "profile") {
    return true
  }

  return false
}
