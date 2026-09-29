import { DocSearch } from "./DocSearch"
import { currentHostname, docNav } from "./docs"

export function DocNav({ currentPath }: { currentPath: string }) {
  return (
    <nav className="dlw-doc-nav" aria-label="Documentation">
      <DocSearch>
        {docNav(currentHostname()).map((group) => (
          <div className="dlw-doc-nav__group" key={group.group}>
            <p className="dlw-doc-nav__title zkm-type-caption">{group.group}</p>
            <ul className="dlw-doc-nav__list">
              {group.items.map((item) => (
                <li key={item.label}>
                  <a
                    className="dlw-doc-nav__link"
                    href={item.path}
                    aria-current={item.path === currentPath ? "page" : undefined}
                    {...(item.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                  >
                    {item.label}
                    {item.external ? <span className="dlw-doc-nav__out"> ↗</span> : null}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </DocSearch>
    </nav>
  )
}
