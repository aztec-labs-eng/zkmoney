import React from "react"
import ReactDOM from "react-dom/client"
import { App } from "./App"

import "@obsidion/web-ds/fonts/fonts.css"
import "@obsidion/web-ds/src/styles/styles.css"
import "@obsidion/web-ds/src/styles/cards-modals.css"
import "./index.css"

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
