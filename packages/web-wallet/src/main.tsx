import React from "react"
import ReactDOM from "react-dom/client"
import { App } from "./App"

// Design-system styles + the Sen brand font (source CSS; the vite alias maps the
// component imports to source too).
import "../../design-system/fonts/fonts.css"
import "../../design-system/src/styles/styles.css"
import "../../design-system/src/styles/cards-modals.css"

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
