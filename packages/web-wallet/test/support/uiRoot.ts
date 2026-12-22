import { createElement, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { DemoModeContext } from "../../src/dev/demoFlag"
import { AnalyticsContext } from "../../src/lib/analytics"
import { BootScreenContext, createBootScreen, type BootScreen } from "../../src/app/bootScreen"
import {
  createDialogLayers,
  DialogLayersContext,
  type DialogLayers,
} from "../../src/app/dialogLayers"
import { ErrorModalContext } from "../../src/errors/errorModal"
import { testAnalytics } from "./analytics"
import { testErrors } from "./errors"
import { testDemo } from "./demo"

const SUITE_UI = Symbol.for("zk.money/test-ui")

function suiteUi(): { bootScreen: BootScreen; dialogs: DialogLayers } {
  const holder = globalThis as { [SUITE_UI]?: { bootScreen: BootScreen; dialogs: DialogLayers } }
  return (holder[SUITE_UI] ??= { bootScreen: createBootScreen(), dialogs: createDialogLayers() })
}

export const testDialogs = (): DialogLayers => suiteUi().dialogs

export function uiRoot(
  container: Element | DocumentFragment,
  wrap: (children: ReactNode) => ReactNode = (children) => children,
): Root {
  const root = createRoot(container)
  const { bootScreen, dialogs } = suiteUi()
  return {
    render: (children: ReactNode) =>
      root.render(
        createElement(
          BootScreenContext.Provider,
          { value: bootScreen },
          createElement(
            DemoModeContext.Provider,
            { value: testDemo() },
            createElement(
              AnalyticsContext.Provider,
              { value: testAnalytics() },
              createElement(
                ErrorModalContext.Provider,
                { value: testErrors() },
                createElement(DialogLayersContext.Provider, { value: dialogs }, wrap(children)),
              ),
            ),
          ),
        ),
      ),
    unmount: () => root.unmount(),
  }
}
