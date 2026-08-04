import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { App } from "./App"

// Design-system styles + the Sen brand font (source CSS; the vite alias maps the component
// imports to source too). index.css holds only campaign-specific layout.
import "../../design-system/fonts/fonts.css"
import "../../design-system/src/styles/styles.css"
import "../../design-system/src/styles/cards-modals.css"
import "./index.css"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
