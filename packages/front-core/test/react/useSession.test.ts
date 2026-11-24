/** `useSession` reads the session the mounted `SessionSource` holds, and refuses a view outside one. */
import { renderHook } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { describe, expect, it } from "vitest"
import type { Session } from "../../src/engine/session/session"
import { memoryStore } from "../../src/engine/store/store"
import { SessionSource, useSession } from "../../src/react/useSession"

describe("useSession", () => {
  it("reads the open session of the mounted SessionSource", () => {
    const session = {} as Session
    const holder = memoryStore<Session | null>(session).readonly
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(SessionSource, { value: holder }, children)

    expect(renderHook(useSession, { wrapper }).result.current).toBe(session)
  })

  it("refuses a view mounted outside a SessionSource", () => {
    expect(() => renderHook(useSession)).toThrow(expect.objectContaining({ code: "invariant" }))
  })
})
