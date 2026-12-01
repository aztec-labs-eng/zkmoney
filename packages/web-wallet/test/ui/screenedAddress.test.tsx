/**
 * The recipient field's screen. It reads the page's pass while the person types, its Retry asks
 * Predicate again instead of reading that pass, and it shows the answer Confirm's check gets.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { ScreeningProvider } from "@obsidion/front-core/react"
import { useScreenedAddress } from "../../src/ui/parts/screening"
import { predicatePage, predicateStandIn } from "../support/predicate"

const RECIPIENT = `0x${"dd".repeat(20)}`
const OTHER = `0x${"ee".repeat(20)}`

let predicate: Awaited<ReturnType<typeof predicateStandIn>>
let page: ReturnType<typeof predicatePage>
let container: HTMLDivElement
let root: Root
let field: ReturnType<typeof useScreenedAddress>

function Field({ address }: { address: string }) {
  field = useScreenedAddress(address)
  return null
}

const show = (address: string) =>
  act(async () =>
    root.render(
      <ScreeningProvider screenings={page.screening}>
        <Field address={address} />
      </ScreeningProvider>,
    ),
  )
const settled = (status: string) =>
  act(() => vi.waitFor(() => expect(field.verdict?.status).toBe(status)))
const asked = (address: string) =>
  predicate.requests.filter((r) => r.from.toLowerCase() === address.toLowerCase()).length

beforeEach(async () => {
  predicate = await predicateStandIn()
  page = predicatePage(predicate.url)
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  await predicate.close()
})

it("reads the page's pass as the person types and the field renders again", async () => {
  await show(RECIPIENT)
  await settled("compliant")
  predicate.answer(RECIPIENT, "blocked")

  await show(RECIPIENT.toUpperCase().replace("0X", "0x"))
  await show(OTHER)
  await settled("compliant")
  await show(RECIPIENT)
  await settled("compliant")
  expect(asked(RECIPIENT)).toBe(1)
})

it("asks Predicate again on Retry, and shows what it answers now", async () => {
  await show(RECIPIENT)
  await settled("compliant")
  predicate.answer(RECIPIENT, "blocked")

  await act(async () => field.rescreen())
  await settled("blocked")
  expect(asked(RECIPIENT)).toBe(2)
})

it("shows the block Confirm's check gets after the field passed the address", async () => {
  await show(RECIPIENT)
  await settled("compliant")
  predicate.answer(RECIPIENT, "blocked")

  await act(async () => {
    await field.screener.screenFresh(RECIPIENT)
  })
  await settled("blocked")
  expect(asked(RECIPIENT)).toBe(2)
})
