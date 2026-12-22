import { vi, type Mock } from "vitest"
import {
  createErrorModal,
  type ErrorModal,
  type ErrorModalPayload,
} from "../../src/errors/errorModal"
import { testAnalytics } from "./analytics"

const SUITE_ERRORS = Symbol.for("zk.money/test-errors")

type SuiteErrors = ErrorModal & { report: Mock<ErrorModal["report"]> }

export function testErrors(): SuiteErrors {
  const holder = globalThis as { [SUITE_ERRORS]?: SuiteErrors }
  return (holder[SUITE_ERRORS] ??= (() => {
    const modal = createErrorModal(testAnalytics().passkeys.tracker)
    return { ...modal, report: vi.fn(modal.report) }
  })())
}

export function onReported(listener: (payload: ErrorModalPayload) => void): () => void {
  const errors = testErrors()
  const take = () => {
    const [shown] = errors.shown.get()
    if (!shown) return
    listener(shown)
    errors.dismiss()
  }
  take()
  return errors.shown.subscribe(take)
}
