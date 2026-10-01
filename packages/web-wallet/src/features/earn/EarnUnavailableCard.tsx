/**
 * What the Earn route shows when no adapter is wired for this network (`useEarnService()` is
 * null): the hero's frame with one sentence in place of a balance, so the page never renders a
 * figure it cannot read. Home hides its banner in the same state.
 */
export function EarnUnavailableCard() {
  return (
    <section className="ww-earn-card ww-earn-hero" aria-label="Savings balance">
      <div className="ww-earn-hero__head">
        <span>Savings balance</span>
      </div>
      <span className="ww-earn-hero__note" data-testid="earn-unavailable">
        Savings isn't available on this network yet.
      </span>
    </section>
  )
}
