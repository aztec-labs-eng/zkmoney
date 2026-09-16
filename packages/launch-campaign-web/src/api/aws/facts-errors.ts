// Only these authored reasons and known exception types may enter operational logs.
export type FactsErrorReason =
  | "invalid-payload"
  | "invalid-arguments"
  | "invalid-environment"
  | "missing-ssm-region"
  | "missing-posthog-key"
  | "missing-posthog-project"
  | "invalid-posthog-host"
  | "missing-campaign-secret"
  | "missing-database-config"
  | "invalid-database-config"

export class FactsConfigError extends Error {
  constructor(public readonly reason: FactsErrorReason) {
    super(`Facts configuration: ${reason}`)
    this.name = "FactsConfigError"
  }
}

const exceptionTypes = new Set([
  "Error",
  "TypeError",
  "AccessDeniedException",
  "KMSAccessDeniedException",
  "KMSInvalidStateException",
  "InvalidKeyId",
  "ParameterNotFound",
  "ResourceNotFoundException",
  "DecryptionFailure",
  "ExpiredTokenException",
  "UnrecognizedClientException",
  "ThrottlingException",
  "TooManyRequestsException",
  "TimeoutError",
  "AbortError",
  "DatabaseError",
])

export function factsErrorDetails(error: unknown) {
  if (error instanceof FactsConfigError) {
    return { errorType: error.name, reason: error.reason }
  }
  const candidates = error instanceof Error ? [error.name, error.constructor?.name] : []
  const errorType = candidates.find((name) => exceptionTypes.has(name)) ?? "UnknownError"
  return { errorType, reason: "operation-failed" }
}
