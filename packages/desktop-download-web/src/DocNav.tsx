import { currentHostname, docNav, downloadPageHref } from "./docs"

export function DocNav({ currentPath }: { currentPath: string }) {
  return (
    <nav className="dlw-doc-nav" aria-label="Documentation">
      {docNav().map((group) => (
        <div className="dlw-doc-nav__group" key={group.group}>
          <p className="dlw-doc-nav__title zkm-type-caption">{group.group}</p>
          <ul className="dlw-doc-nav__list">
            {group.items.map((item) => (
              <li key={item.path}>
                <a
                  className="dlw-doc-nav__link"
                  href={item.path}
                  aria-current={item.path === currentPath ? "page" : undefined}
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <a
        className="dlw-doc-nav__home zkm-type-body-sm"
        href={downloadPageHref(currentHostname())}
      >
        ← Download zk.money Desktop
      </a>
    </nav>
  )
}
