/**
 * Canary for the react-router internal `useBack` depends on: BrowserRouter stamps
 * `{ idx }` into window.history.state and increments it on push. If a router
 * upgrade changes that shape, every back arrow silently degrades to its fallback —
 * this is the one test that fails loudly instead.
 */
import React, { act, useEffect, useRef } from "react"
import { createRoot } from "react-dom/client"
import { BrowserRouter, useNavigate } from "react-router-dom"
import { describe, expect, it } from "vitest"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

function Pusher() {
  const navigate = useNavigate()
  const pushed = useRef(false)
  useEffect(() => {
    if (pushed.current) return
    pushed.current = true
    navigate("/x")
  }, [navigate])
  return null
}

describe("react-router history.state.idx contract", () => {
  it("stamps idx and increments it on push", async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(
        <BrowserRouter>
          <Pusher />
        </BrowserRouter>,
      )
    })
    expect((window.history.state as { idx?: number } | null)?.idx).toBe(1)
    await act(async () => root.unmount())
    container.remove()
  })
})
