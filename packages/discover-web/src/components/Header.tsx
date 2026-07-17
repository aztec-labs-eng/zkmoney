export function Header() {
  return (
    <header className="dw-header">
      <a className="dw-wordmark" href="#top" aria-label="zk.money — back to top">
        zk.<span>money</span>
      </a>
      <a className="dw-header-cta" href="#features" aria-label="Skip to features">
        <span className="dw-label-full" aria-hidden="true">
          Skip to features
        </span>
        <span className="dw-label-short" aria-hidden="true">
          Features
        </span>
      </a>
    </header>
  )
}
