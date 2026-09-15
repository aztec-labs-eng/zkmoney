/**
 * Point the AWS SDK's default credential chain at the target environment's account. Injected env
 * credentials win (CI's OIDC role), an explicitly exported AWS_PROFILE is honored (with a warning
 * when it doesn't look like the target environment's), and otherwise the environment's standard
 * SSO profile zkmoney-<env> is selected. Must run before any SDK client makes a request.
 */
export function selectAwsProfile(env: string): void {
  if (process.env.AWS_ACCESS_KEY_ID) {
    console.log("aws credentials: injected env keys")
    return
  }
  const standard = `zkmoney-${env}`
  if (!process.env.AWS_PROFILE) process.env.AWS_PROFILE = standard
  if (process.env.AWS_PROFILE !== standard) {
    console.warn(
      `aws profile: ${process.env.AWS_PROFILE} (exported; standard for ${env} is ${standard})`,
    )
  } else {
    console.log(`aws profile: ${process.env.AWS_PROFILE}`)
  }
}

/** Where an environment's campaign stack runs (iac/launch-campaign): staging and prod in the US for
 * data residency, dev in London. AWS_REGION overrides. */
export function defaultRegion(env: string): string {
  return env === "dev" ? "eu-west-2" : "us-east-1"
}

/** The GitHub environment holding an environment's front-end build variables and deploy role, the
 * one deploy-launch-campaign.yml's publish job runs in. GitHub calls the prod slot "production". */
export function githubEnvironment(env: string): string {
  return `launch-campaign-${env === "prod" ? "production" : env}`
}
