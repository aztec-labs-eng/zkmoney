import { Component, type ReactNode } from "react"
import { CRASHED, crashOf } from "../../logic/crash/crash"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { createReports, type Reports } from "../../logic/report/report"
import { BlockedScreen } from "../BlockedScreen/BlockedScreen"

interface State {
  /** A screen threw while it rendered, until Try again. */
  crashed: boolean
  /** The crash's report, which the wallet page sends. */
  reports?: Reports
}

/**
 * The app's screens, until one throws while it renders: then "This screen stopped working" stands
 * in for them, in place of the app closing. Try again mounts them afresh, and the wallet page,
 * which runs apart from them, keeps the account open. Report sends the crash through the page while
 * one runs. The screen it shows reads only its own props, so it can't throw in turn.
 */
export class CrashBoundary extends Component<{ engine: EngineClient; children: ReactNode }, State> {
  state: State = { crashed: false }

  static getDerivedStateFromError(): Partial<State> {
    return { crashed: true }
  }

  componentDidCatch(error: unknown) {
    const crash = crashOf(error)
    const { engine } = this.props
    this.setState({
      reports: createReports(({ title }) => engine.request("reportCrash", { title, ...crash })),
    })
  }

  /** Whether the wallet page runs, which a report goes through. */
  private paged() {
    try {
      return !!this.props.engine.getState()
    } catch {
      return false
    }
  }

  private again = () => this.setState({ crashed: false, reports: undefined })

  render() {
    const { crashed, reports } = this.state
    if (!crashed) return this.props.children
    return (
      <BlockedScreen
        kind="crashed"
        onPress={this.again}
        report={reports && this.paged() ? { failure: CRASHED, reports } : undefined}
      />
    )
  }
}
