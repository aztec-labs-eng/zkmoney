import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "../../design-system/fonts/fonts.css"
import "../../design-system/src/styles/styles.css"
import "../../design-system/src/styles/cards-modals.css"
import "@fontsource/geist-mono/400.css"
import "@fontsource/geist-mono/500.css"
import "@fontsource/geist-mono/700.css"
import "@fontsource-variable/outfit"
import "./index.css"
import { App } from "./App"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
