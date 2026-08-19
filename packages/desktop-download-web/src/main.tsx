import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "../../design-system/fonts/fonts.css"
import "../../design-system/src/styles/styles.css"
import "./app.css"
import { App } from "./App"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
