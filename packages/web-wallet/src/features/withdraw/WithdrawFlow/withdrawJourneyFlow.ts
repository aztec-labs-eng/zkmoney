/** A journey mock's playback: each seeded state shows `at` ms after the screen opens. */
import type { WithdrawalRecord } from "@obsidion/front-core"
import type { ScreenFlow } from "../../../ui/useScreenFlow"

export interface JourneyState {
  at: number
  signing?: boolean
  record?: WithdrawalRecord
}

export function openWithdrawJourney(
  live: () => JourneyState[] | undefined,
  show: (state: JourneyState) => void,
): ScreenFlow {
  return {
    start(signal) {
      const timers = (live() ?? []).map((state) => setTimeout(() => show(state), state.at))
      signal.addEventListener("abort", () => timers.forEach(clearTimeout))
    },
  }
}
