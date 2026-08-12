import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "../../design-system/src/styles/styles.css"
import "./app.css"
import { App } from "./App"
import { preloadImages } from "./preloadImages"

preloadImages()

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
