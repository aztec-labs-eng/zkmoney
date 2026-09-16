// Runs the AWS and Terraform CLIs for the campaign facts helpers. A failure surfaces as a bounded
// diagnostic code; raw CLI output never reaches deployment logs.
import { spawnSync } from "node:child_process"

export class CommandFailure extends Error {
  readonly code: string

  constructor(operation: string, code: string) {
    const hint = "check the matching AWS access, runtime, or Terraform configuration"
    super(`${operation} failed (${code}); ${hint}`)
    this.name = "CommandFailure"
    this.code = code
  }
}

const AWS_CODES = new Set([
  "AccessDenied",
  "AccessDeniedException",
  "UnauthorizedOperation",
  "ExpiredToken",
  "ExpiredTokenException",
  "InvalidClientTokenId",
  "UnrecognizedClientException",
  "InvalidSignatureException",
  "ResourceNotFoundException",
  "ResourceConflictException",
  "TooManyRequestsException",
  "ThrottlingException",
  "Throttling",
  "ValidationException",
  "ValidationError",
  "InvalidParameterValueException",
  "ServiceException",
  "InternalServerException",
  "KMSAccessDeniedException",
  "KMSInvalidStateException",
  "InvalidKeyId",
])

const STDERR_CODES: ReadonlyArray<readonly [pattern: string, code: string]> = [
  ["error acquiring the state lock", "terraform-state-locked"],
  ["backend configuration changed", "terraform-backend-changed"],
  ["cannot import non-existent", "terraform-import-resource-missing"],
  ["resource already managed", "terraform-resource-already-managed"],
  ["unable to locate credentials", "aws-credentials-missing"],
  ["could not be found", "aws-profile-or-resource-missing"],
  ["sso session", "aws-sso-session-invalid"],
  ["sso token", "aws-sso-session-invalid"],
  ["could not connect to the endpoint", "aws-endpoint-unreachable"],
  ["connect timeout", "aws-connect-timeout"],
  ["read timeout", "aws-read-timeout"],
  ["ssl validation failed", "aws-tls-validation-failed"],
]

export function commandFailure(operation: string, stderr: string): CommandFailure {
  const aws = /An error occurred \(([^)]+)\)/.exec(stderr)
  if (aws && AWS_CODES.has(aws[1])) return new CommandFailure(operation, aws[1])
  const text = stderr.toLowerCase()
  const known = STDERR_CODES.find(([pattern]) => text.includes(pattern))
  return new CommandFailure(operation, known ? known[1] : "unclassified-command-error")
}

/** Terraform state and paginated AWS listings run to several MiB; Node's default is 1 MiB. */
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024

/** Runs one command and returns its stdout. */
export function run(operation: string, command: string, args: string[]): string {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: MAX_OUTPUT_BYTES })
  if (result.error) {
    const { code } = result.error as NodeJS.ErrnoException
    throw new CommandFailure(operation, code ?? "spawn-failed")
  }
  if (result.status !== 0) throw commandFailure(operation, result.stderr)
  return result.stdout
}

export function awsRegion(): string {
  return process.env.AWS_REGION ?? "us-east-1"
}

/** Runs one command whose stdout must be JSON. */
export function runJson<T>(operation: string, command: string, args: string[]): T {
  const stdout = run(operation, command, args)
  try {
    return JSON.parse(stdout) as T
  } catch {
    throw new CommandFailure(operation, "invalid-json-output")
  }
}

/** Runs one AWS CLI call in the deployment region and parses its JSON output. */
export function aws<T>(args: string[]): T {
  const operation = `AWS ${args[0]} ${args[1]}`
  return runJson(operation, "aws", ["--region", awsRegion(), ...args, "--output", "json"])
}
