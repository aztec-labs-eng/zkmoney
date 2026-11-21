/** The Games tab: Doubler's Games screen, given the games ranked above Doubler, which it cannot import. */
import { GamesScreen } from "../../features/doubler/GamesScreen/GamesScreen"
import {
  FlipRequestStart,
  useFlipRequestRows,
} from "../../features/flipRequest/FlipRequestsSection/FlipRequestsSection"

export function GamesTab() {
  const flipRequests = useFlipRequestRows()
  return <GamesScreen moreStarts={<FlipRequestStart />} moreRows={[flipRequests]} />
}
