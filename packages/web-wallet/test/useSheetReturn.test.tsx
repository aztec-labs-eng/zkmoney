import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { useSheetReturn } from "../src/ui/screens/useSheetReturn"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

let api: {
  sheet: string | null
  back: (() => void) | undefined
  openFromSheet: (detail: string) => void
  openElsewhere: (detail: string) => void
  close: () => void
}

function Harness() {
  const [sheet, setSheet] = useState<string | null>(null)
  const [detail, setDetail] = useState<string | null>(null)
  const sheetReturn = useSheetReturn([detail], setSheet)
  api = {
    sheet,
    back: sheetReturn.back(detail, () => setDetail(null)),
    openFromSheet: (d) => {
      sheetReturn.open("run", d)
      setDetail(d)
    },
    openElsewhere: setDetail,
    close: () => setDetail(null),
  }
  return null
}

describe("useSheetReturn", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    root = createRoot(container)
    await act(async () => root.render(<Harness />))
  })

  afterEach(() => act(() => root.unmount()))

  it("goes back to the sheet that opened the detail", async () => {
    await act(async () => api.openFromSheet("0xa1"))
    await act(async () => api.back!())
    expect(api.sheet).toBe("run")
    expect(api.back).toBeUndefined()
  })

  it("forgets the sheet once the detail closes, so a later visit has no Back", async () => {
    await act(async () => api.openFromSheet("0xa1"))
    await act(async () => api.close())
    await act(async () => api.openElsewhere("0xa1"))
    expect(api.back).toBeUndefined()
  })

  it("gives no Back to a detail the sheet did not open", async () => {
    await act(async () => api.openElsewhere("0xa1"))
    expect(api.back).toBeUndefined()
  })
})
