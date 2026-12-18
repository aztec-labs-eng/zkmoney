/**
 * Across's terms on a cross-chain review: the action waits for the box, and an account that
 * accepted these terms is not asked again.
 */
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it } from "vitest"
import { createTermsAcceptances, memoryBackend, openDatabase } from "@obsidion/front-core"
import {
  useAcrossTerms,
  type AcrossTermsState,
} from "@obsidion/wallet-features/flows/across/useAcrossTerms"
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

/** A review's slot for the terms, and its action, which waits for them. */
function Review({
  termsAcceptances,
  onSend,
}: {
  termsAcceptances: ReturnType<typeof createTermsAcceptances>
  onSend: (terms: AcrossTermsState) => void
}) {
  const terms = useAcrossTerms({ termsAcceptances })
  return (
    <>
      <AcrossTerms terms={terms} />
      <button type="button" disabled={!terms.accepted} onClick={() => onSend(terms)}>
        Deposit
      </button>
    </>
  )
}

const box = () => host.querySelector<HTMLInputElement>('[data-testid="across-terms-accept"]')
const send = () => host.querySelector<HTMLButtonElement>("button:not([data-testid])")!

it("holds the action until the box is ticked, then asks no more once the acceptance is saved", async () => {
  const backend = memoryBackend()
  const termsAcceptances = createTermsAcceptances({ db: openDatabase(backend) })
  let saving: Promise<void> | undefined
  const onSend = (terms: AcrossTermsState) => (saving = terms.save())
  await act(async () => root.render(<Review termsAcceptances={termsAcceptances} onSend={onSend} />))
  expect(host.textContent).toContain(copy.powered)
  expect(send().disabled).toBe(true)
  act(() => box()!.click())
  expect(send().disabled).toBe(false)
  await act(async () => {
    send().click()
    await saving
  })

  act(() => root.unmount())
  root = pageRoot(host)
  const reopened = createTermsAcceptances({ db: openDatabase(backend) })
  await act(async () => root.render(<Review termsAcceptances={reopened} onSend={onSend} />))
  await act(async () => {})
  expect(box()).toBeNull()
  expect(send().disabled).toBe(false)
  expect(host.textContent).toContain(copy.powered)
})
