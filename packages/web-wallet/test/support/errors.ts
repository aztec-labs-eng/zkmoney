import { vi, type Mock } from "vitest"
import {
  createErrorModal,
  type ErrorModal,
  type ErrorModalPayload,
} from "../../src/errors/errorModal"
import { testAnalytics } from "./analytics"

/** Survives a suite that imports the wallet's modules afresh, as the page core does. */
const SUITE_ERRORS = Symbol.for("zk.money/test-errors")

type SuiteErrors = ErrorModal & {
  report: Mock<ErrorModal["report"]>
  notice: Mock<ErrorModal["notice"]>
}

/**
 * The suite's error modal, built on first use, as the wallet entry builds one per page. Its
 * `report` and `notice` are spies, so a suite reads what its views and flows raised.
 */
export function testErrors(): SuiteErrors {
  const holder = globalThis as { [SUITE_ERRORS]?: SuiteErrors }
  return (holder[SUITE_ERRORS] ??= (() => {
    const modal = createErrorModal(testAnalytics().passkeys.tracker)
    return { ...modal, report: vi.fn(modal.report), notice: vi.fn(modal.notice) }
  })())
}

/**
 * Hears every failure the suite reports, in order, starting with any already waiting. Each one
 * closes as it is heard, so none waits behind another.
 */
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
