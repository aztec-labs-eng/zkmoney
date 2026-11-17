// A failure in the words of the wallet's error catalog, whether it was raised or a record kept it.
import { toFailure, type ErrorCode, type Failure } from "@obsidion/core/errors"
import {
  errorCopy,
  errorWords,
  withdrawalFailureText,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { PasskeyPolicyError } from "@obsidion/passkey-web"
import type { EngineFailure } from "../protocol"

const words: Partial<Record<ErrorCode, string>> = errorWords

export const failureOf = (e: unknown): EngineFailure => ({
  ...toFailure(e),
  message: errorCopy(e) ?? errorWords.unknown,
  ...(e instanceof PasskeyPolicyError && { refusal: { name: e.name, message: e.message } }),
})

/**
 * A kept failure has no data for the words' placeholders, as a raised one with none has. A
 * withdrawal's reads the words the web wallet shows for a failed withdrawal, which name a dropped
 * link's retry; any other record's reads the catalog.
 */
export const keptFailure = (
  failure: Failure,
  withdrawal?: Pick<WithdrawalRecord, "source">,
): EngineFailure => ({
  ...failure,
  message:
    (withdrawal && withdrawalFailureText({ ...withdrawal, failure })) ??
    words[failure.code] ??
    errorWords.unknown,
})
