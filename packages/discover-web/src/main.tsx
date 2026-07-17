import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./styles/tokens.css"
import "./styles/global.css"
import { App } from "./App"
import { resolveSiteMode } from "./content/site"

const mode = resolveSiteMode(import.meta.env.VITE_SITE_MODE as string | undefined, window.location.search)

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App mode={mode} />
  </StrictMode>,
)
