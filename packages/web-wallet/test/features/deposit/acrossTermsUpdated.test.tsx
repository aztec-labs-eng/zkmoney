/**
 * Across's terms once Across updates them: an account that accepted earlier terms is asked again
 * and told why, and an acceptance saves the date Across's pages carry.
 */
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import {
  createTermsAcceptances,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  termsDates,
  type TermsDates,
} from "@obsidion/front-core"
import {
  ACROSS_TERMS_URL,
  useAcrossTerms,
  type AcrossTermsState,
} from "@obsidion/wallet-features/flows/useAcrossTerms"
import { fmt } from "../../../src/lib/fmt"
import { AcrossTerms } from "../../../src/ui/parts/AcrossTerms/AcrossTerms"
import copy from "../../../src/ui/parts/AcrossTerms/AcrossTerms.copy"
import { pageRoot } from "../../support/page"

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = pageRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** A page whose zkmoney-api answers `dates`. */
const pageAnswering = (dates: TermsDates) => ({
  termsDates: termsDates(
    queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() }),
    async () => dates,
  ),
})
const noDates = pageAnswering({})

/** A review's slot for the terms, and its action, which waits for them. */
function Review({
  termsAcceptances,
  page = noDates,
  onSend,
}: {
  termsAcceptances: ReturnType<typeof createTermsAcceptances>
  page?: ReturnType<typeof pageAnswering>
  onSend: (terms: AcrossTermsState) => void
}) {
  const terms = useAcrossTerms({ termsAcceptances, page })
  return (
    <>
      <AcrossTerms terms={terms} />
      <button
        type="button"
        data-testid="send"
        disabled={!terms.accepted}
        onClick={() => onSend(terms)}
      >
        Deposit
      </button>
    </>
  )
}

const box = () => host.querySelector<HTMLInputElement>('[data-testid="across-terms-accept"]')
const notice = () => host.querySelector('[data-testid="across-terms-notice"]')
const send = () => host.querySelector<HTMLButtonElement>('[data-testid="send"]')!

/** Ticks the box and sends, and waits for the acceptance to save. */
async function acceptAndSend(saved: () => Promise<void> | undefined) {
  act(() => box()!.click())
  await act(async () => {
    send().click()
    await saved()
  })
}

it("asks again, saying Across updated its terms, once its pages carry a later date", async () => {
  const backend = memoryBackend()
  let saving: Promise<void> | undefined
  const onSend = (terms: AcrossTermsState) => (saving = terms.save())
  await act(async () =>
    root.render(
      <Review
        termsAcceptances={createTermsAcceptances({ db: openDatabase(backend) })}
        onSend={onSend}
      />,
    ),
  )
  await acceptAndSend(() => saving)

  const updated = pageAnswering({ [ACROSS_TERMS_URL]: "2027-01-05" })
  const reopen = async () => {
    act(() => root.unmount())
    root = pageRoot(host)
    const termsAcceptances = createTermsAcceptances({ db: openDatabase(backend) })
    await act(async () =>
      root.render(<Review termsAcceptances={termsAcceptances} page={updated} onSend={onSend} />),
    )
    await act(async () => {})
  }
  await reopen()
  expect(notice()?.textContent).toBe(fmt(copy.updated, { date: "5 Jan 2027" }))
  expect(send().disabled).toBe(true)
  await acceptAndSend(() => saving)

  await reopen()
  expect(box()).toBeNull()
  expect(notice()).toBeNull()
})

it("saves the date Across's pages carry when the box is ticked before the dates land", async () => {
  const backend = memoryBackend()
  let answer: (dates: TermsDates) => void = () => {}
  const late = {
    termsDates: termsDates(
      queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() }),
      () => new Promise<TermsDates>((resolve) => (answer = resolve)),
    ),
  }
  let saving: Promise<void> | undefined
  const onSend = (terms: AcrossTermsState) => (saving = terms.save())
  await act(async () =>
    root.render(
      <Review
        termsAcceptances={createTermsAcceptances({ db: openDatabase(backend) })}
        page={late}
        onSend={onSend}
      />,
    ),
  )
  act(() => box()!.click())
  act(() => send().click())
  await act(async () => {
    answer({ [ACROSS_TERMS_URL]: "2027-01-05" })
    await saving
  })

  act(() => root.unmount())
  root = pageRoot(host)
  const reopened = createTermsAcceptances({ db: openDatabase(backend) })
  const updated = pageAnswering({ [ACROSS_TERMS_URL]: "2027-01-05" })
  await act(async () =>
    root.render(<Review termsAcceptances={reopened} page={updated} onSend={onSend} />),
  )
  await act(async () => {})
  expect(box()).toBeNull()
  expect(notice()).toBeNull()
})
