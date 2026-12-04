/** The boot screen's splash clears when its fade in index.html ends, and a new hold keeps it. */
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createBootScreen } from "../../src/app/bootScreen"

/** A promise the test settles, standing in for the fade's `finished`. */
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const COPY = { inShell: false, covers: false }
const { body } = document
let splash: HTMLDivElement
/** The next animation frame, after the splash has looked for the page's text. */
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
/** Runs every pending promise callback, the splash's clear among them. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
/** The splash's fade, the one finite animation running in the page. */
const fading = (finished: Promise<void>) => {
  body.getAnimations = () => [
    {
      effect: { target: splash, getTiming: () => ({ iterations: 1 }) },
      finished,
    } as unknown as Animation,
  ]
}

beforeEach(() => {
  const root = document.createElement("div")
  root.id = "root"
  root.textContent = "x"
  splash = document.createElement("div")
  splash.id = "boot-splash"
  body.append(root, splash)
})
afterEach(() => {
  body.replaceChildren()
  delete body.dataset.booting
  delete body.dataset.bootLeaving
  Reflect.deleteProperty(body, "getAnimations")
})

describe("createBootScreen", () => {
  it("clears the splash once its fade has finished, and not before", async () => {
    const release = createBootScreen().hold(COPY)
    const fade = deferred()
    fading(fade.promise)
    release()
    await frame()
    expect(body.dataset.bootLeaving).toBe("")
    await settle()
    expect(body.dataset.booting).toBe("full")
    expect(body.dataset.bootLeaving).toBe("")
    fade.resolve()
    await settle()
    expect(body.dataset.booting).toBeUndefined()
    expect(body.dataset.bootLeaving).toBeUndefined()
  })

  it("keeps the splash up when a new hold comes before its fade has finished", async () => {
    const screen = createBootScreen()
    screen.hold(COPY)()
    const fade = deferred()
    fading(fade.promise)
    await frame()
    expect(body.dataset.bootLeaving).toBe("")
    screen.hold(COPY)
    fade.resolve()
    await settle()
    expect(body.dataset.booting).toBe("full")
    expect(body.dataset.bootLeaving).toBeUndefined()
  })

  it("ends a log-out's boot screen once the next page shows its first screen", async () => {
    sessionStorage.setItem("webwallet.loggingOut", "")
    document.documentElement.dataset.loggingOut = ""
    const release = createBootScreen().hold(COPY)
    expect(document.documentElement.dataset.loggingOut).toBe("")
    release()
    await frame()
    expect(document.documentElement.dataset.loggingOut).toBeUndefined()
    expect(sessionStorage.getItem("webwallet.loggingOut")).toBeNull()
  })

  it("shows the newest held label, and the painted line once no hold names one", () => {
    const line = document.createElement("span")
    line.id = "boot-splash-label"
    line.textContent = "painted"
    splash.append(line)
    const screen = createBootScreen()
    screen.hold(COPY)
    const first = screen.hold({ ...COPY, label: "first" })
    const second = screen.hold({ ...COPY, label: "second" })
    expect(line.textContent).toBe("second")
    second()
    expect(line.textContent).toBe("first")
    first()
    expect(line.textContent).toBe("painted")
  })
})
