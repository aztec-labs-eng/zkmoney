import { createElement, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { BootScreenContext, createBootScreen } from "../../src/ui/bootScreen"
import { createDialogLayers, DialogLayersContext } from "../../src/ui/dialogLayers"

/**
 * A root whose trees render under its own boot screen and dialog layers, as the wallet entry's do,
 * each wrapped by `wrap`.
 */
export function uiRoot(
  container: Element | DocumentFragment,
  wrap: (children: ReactNode) => ReactNode = (children) => children,
): Root {
  const root = createRoot(container)
  const bootScreen = createBootScreen()
  const dialogs = createDialogLayers()
  return {
    render: (children: ReactNode) =>
      root.render(
        createElement(
          BootScreenContext.Provider,
          { value: bootScreen },
          createElement(DialogLayersContext.Provider, { value: dialogs }, wrap(children)),
        ),
      ),
    unmount: () => root.unmount(),
  }
}
