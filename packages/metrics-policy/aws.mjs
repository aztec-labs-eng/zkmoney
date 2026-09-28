import { execFileSync } from "node:child_process"

/** Runs one AWS CLI call with the tier's profile. Errors name the call, never its arguments. */
export function aws(tier, args, region = process.env.AWS_REGION || "eu-west-2") {
  const profile = process.env[`METRICS_AWS_PROFILE_${tier.toUpperCase()}`] || `zkmoney-${tier}`
  try {
    return JSON.parse(
      execFileSync("aws", ["--profile", profile, "--region", region, ...args, "--output", "json"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 8 * 1024 * 1024,
      }),
    )
  } catch {
    throw new Error(
      `AWS ${args[0]} ${args[1]} failed for ${tier}; check profile ${profile} and its permissions`,
    )
  }
}
