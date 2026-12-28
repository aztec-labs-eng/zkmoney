import { Component, Fragment, type ErrorInfo, type ReactNode } from "react"
import { CRASHED, crashOf } from "../../logic/crash/crash"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { createReports, type Reports } from "../../logic/report/report"
import { BlockedScreen } from "../BlockedScreen/BlockedScreen"

interface State {
  /** A screen threw while it rendered, until Try again. */
  crashed: boolean
  /** The crash's report, which the wallet page sends. */
  reports?: Reports
  /** Counts the mounts of the screens: Try again mounts them afresh. */
  mount: number
}

/**
 * The app's screens, until one throws while it renders: then "This screen stopped working" stands
 * in for them, in place of the app closing. Try again mounts them afresh, and the wallet page,
 * which runs apart from them, keeps the account open. Report sends the crash through the page while
 * one runs. The screen it shows reads only its own props, so it can't throw in turn.
 */
export class CrashBoundary extends Component<{ engine: EngineClient; children: ReactNode }, State> {
  state: State = { crashed: false, mount: 0 }

  static getDerivedStateFromError(): Partial<State> {
    return { crashed: true }
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    const crash = crashOf(error, info.componentStack)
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

  private again = () => this.setState(({ mount }) => ({ crashed: false, mount: mount + 1 }))

  render() {
    const { crashed, reports, mount } = this.state
    if (!crashed) return <Fragment key={mount}>{this.props.children}</Fragment>
    return (
      <BlockedScreen
        kind="crashed"
        onPress={this.again}
        report={reports && this.paged() ? { failure: CRASHED, reports } : undefined}
      />
    )
  }
}
