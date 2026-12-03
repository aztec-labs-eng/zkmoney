import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "../../design/web/fonts/fonts.css"
import "../../design/web/src/styles/styles.css"
import "./app.css"
import { App } from "./App"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
