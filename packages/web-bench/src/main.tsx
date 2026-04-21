import { createRoot } from "react-dom/client"
import App from "./App"
import "./index.css"

// StrictMode intentionally omitted — the double-mount behavior triggers two
// PXE/ContractService init passes, which is expensive and noisy for a bench
// tool. If you ever need it, wrap App in <StrictMode>.
createRoot(document.getElementById("root") as HTMLElement).render(<App />)
