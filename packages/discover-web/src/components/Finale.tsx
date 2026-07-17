import { CHAPTERS } from "../content/chapters"
import { FEATURES, MODE_CONTENT, SOCIAL_X_URL } from "../content/site"
import type { SiteMode } from "../content/types"

const finale = CHAPTERS[CHAPTERS.length - 1]

/** Journey resolution: invitation, verified feature index, footer. Rendered as
 * flowing content in both the cinematic and static experiences. */
export function FinaleContent({ mode }: { mode: SiteMode }) {
  const m = MODE_CONTENT[mode]
  return (
    <>
      <div className="dw-finale" data-testid="finale">
        <h2 className="dw-finale-heading" id={`${finale.id}-title`}>
          {finale.heading}
        </h2>
        <p className="dw-finale-sub">{finale.paragraphs[0]}</p>
        <div className="dw-finale-ctas">
          <a
            className="dw-cta-primary"
            href={m.primary.href}
            {...(m.primary.external ? { target: "_blank", rel: "noreferrer noopener" } : {})}
            data-testid="cta-primary"
          >
            {m.primary.label}
            {m.primary.external && <ExternalIcon />}
          </a>
          {m.secondary && (
            <a className="dw-cta-secondary" href={m.secondary.href} data-testid="cta-secondary">
              {m.secondary.label}
            </a>
          )}
        </div>
        <p className="dw-availability" data-testid="availability">
          {m.availability}
        </p>
      </div>

      <section className="dw-features" id="features" aria-labelledby="features-title">
        <h2 id="features-title">Everything zk.money does today</h2>
        <p className="dw-features-sub">
          Feature status reflects the current private-beta build. Each card links back to its moment
          in the journey. One supported stablecoin at launch.
        </p>
        <ul className="dw-feature-list">
          {FEATURES.map((f) => (
            <li key={f.id}>
              <a className="dw-feature" href={`#${f.chapterId}`} data-feature={f.id}>
                <h3>
                  {f.title}
                  <span className={`dw-feature-status dw-feature-status--${f.status}`}>
                    {f.status === "live" ? "Live" : "Coming soon"}
                  </span>
                </h3>
                <p>{f.body}</p>
              </a>
            </li>
          ))}
        </ul>
      </section>

      <footer className="dw-footer">
        <div>
          <a href="#top" data-testid="replay">
            ↺ Replay the journey
          </a>
        </div>
        <div className="dw-footer-links">
          <a href={SOCIAL_X_URL} target="_blank" rel="noreferrer noopener">
            @obsidionlabs
          </a>
          <a href="https://aztec.network" target="_blank" rel="noreferrer noopener">
            Built on Aztec
          </a>
          <span>This site loads no trackers and collects nothing.</span>
        </div>
      </footer>
    </>
  )
}

function ExternalIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 13 13" aria-hidden="true">
      <path
        d="M4 2.5h6.5V9M10.5 2.5 2.5 10.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
