// Loaded only in desktop builds, at the launcher's settings path; none of the wallet boot loads here.
// eslint-disable-next-line local/barrel -- ZKM-1668
import "../../../design-system/src/styles/styles.css"
import "../ui/shell/shell.css"
import "./desktopSettings.css"
import { DesktopSettingsScreen } from "./DesktopSettingsScreen"

export default function DesktopSettings() {
  document.title = "zk.money Desktop — endpoint settings"
  return <DesktopSettingsScreen />
}
