import appStoreBadge from "../../../assets/app-stores/app-store-badge.svg"
import googlePlayBadge from "../../../assets/app-stores/google-play-badge.png"
import copy from "./AppStoreLinks.copy"
import styles from "./AppStoreLinks.module.css"

/** The listings of the zk.money app's production build, `money.zk.mobile`. */
const STORES = [
  {
    href: "https://apps.apple.com/app/id6838345195",
    badge: appStoreBadge,
    label: copy.appStore,
    testId: "app-store-link",
  },
  {
    href: "https://play.google.com/store/apps/details?id=money.zk.mobile",
    badge: googlePlayBadge,
    label: copy.googlePlay,
    testId: "google-play-link",
  },
] as const

/** The App Store and Google Play badges, each opening the app's listing in a new tab. */
export function AppStoreLinks() {
  return (
    <div className={styles.root} data-testid="app-store-links">
      <p className={styles.title}>{copy.title}</p>
      <div className={styles.badges}>
        {STORES.map((store) => (
          <a
            key={store.testId}
            className={styles.link}
            href={store.href}
            target="_blank"
            rel="noopener noreferrer"
            data-testid={store.testId}
          >
            <img className={styles.badge} src={store.badge} alt={store.label} />
          </a>
        ))}
      </div>
    </div>
  )
}
