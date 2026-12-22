import type { PasskeyRequestScope } from "@obsidion/passkey-web"

export type AttemptStatus = ((status: string) => void) & {
  readonly passkeyScope?: PasskeyRequestScope
}

export function statusForAttempt(
  own: PasskeyRequestScope,
  status: (value: string) => void = () => {},
): AttemptStatus {
  return Object.assign((value: string) => status(value), { passkeyScope: own })
}

export function scopeOfStatus(status: unknown): PasskeyRequestScope | undefined {
  return typeof status === "function" ? (status as AttemptStatus).passkeyScope : undefined
}
