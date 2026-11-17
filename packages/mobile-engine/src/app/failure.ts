// A failure in the words of the wallet's error catalog, whether it was raised or a record kept it.
import { toFailure, type ErrorCode, type Failure } from "@obsidion/core/errors"
import { errorCopy, errorWords } from "@obsidion/front-core"
import { PasskeyPolicyError } from "@obsidion/passkey-web"
import type { EngineFailure } from "../protocol"

const words: Partial<Record<ErrorCode, string>> = errorWords

export const failureOf = (e: unknown): EngineFailure => ({
  ...toFailure(e),
  message: errorCopy(e) ?? errorWords.unknown,
  ...(e instanceof PasskeyPolicyError && { refusal: { name: e.name, message: e.message } }),
})

/** A kept failure has no data for the words' placeholders, as a raised one with none has. */
export const keptFailure = (failure: Failure): EngineFailure => ({
  ...failure,
  message: words[failure.code] ?? errorWords.unknown,
})
