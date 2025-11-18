// Entry point for development build
// Polyfills must load first
import "./src/polyfills"

// Register the root component
import { registerRootComponent } from "expo"
import App from "./App"

registerRootComponent(App)
