import {
  derived,
  memoryStore,
  nameCheck,
  normalizeTag,
  type NameAvailability,
  type ProbePage,
  type SignupStash,
} from "@obsidion/front-core/headless"

const VERDICTS: Partial<Record<NameAvailability, string>> = {
  "available": "available",
  "reserved": "taken",
  "blocked": "blocked",
  "blocked-reserved": "blocked",
}

export interface TagPickDeps {
  page: ProbePage
  screen: "activation" | "settings"
  current?: string
  signup?: Pick<SignupStash, "state" | "setTagDraft">
  fire: FireTagPickEvent
}

export type FireTagPickEvent = (
  ...event:
    | [event: "name_sheet_opened", props: { screen: TagPickDeps["screen"] }]
    | [event: "onboarding_handle_checked", props: { status: string }]
) => void

export function openTagPickFlow(deps: TagPickDeps) {
  const { signup, fire } = deps
  const typed = memoryStore(signup?.state.get().tagDraft ?? "")
  const names = nameCheck(
    deps.page,
    derived([typed], (text) => {
      const handle = normalizeTag(text)
      return handle !== null && handle !== deps.current ? { handle } : undefined
    }),
  )
  const progress = memoryStore<{ busy: boolean; error?: unknown }>({ busy: false })
  const view = derived([typed, names.check, progress], (text, { status, checking }, p) => {
    const name = normalizeTag(text)
    return { typed: text, name, status, checking, available: status === "available", ...p }
  })
  let reported: string | undefined

  return {
    view,
    type(raw: string) {
      typed.set(raw.replace(/^@/, "").toLowerCase())
      signup?.setTagDraft(typed.get())
    },
    async pick(run: (name: string) => Promise<void>) {
      const { name, available, busy } = view.get()
      if (!available || busy || name === null) return
      progress.set({ busy: true })
      try {
        await run(name)
        progress.set({ busy: false })
      } catch (error) {
        progress.set({ busy: false, error })
      }
    },
    start(signal: AbortSignal) {
      fire("name_sheet_opened", { screen: deps.screen })
      const off = names.answer.subscribe(() => {
        const answer = names.answer.get()
        const verdict = answer && VERDICTS[answer.probe.status]
        if (!answer || !verdict || reported === answer.key.handle) return
        reported = answer.key.handle
        fire("onboarding_handle_checked", { status: verdict })
      })
      signal.addEventListener("abort", off)
      names.start(signal)
    },
  }
}
