// Shown for a 404 (tag not registered / no stealth keys) and for an apex /
// invalid subdomain. v1 uses one generic copy; distinguishing "your own handle
// isn't set up yet" from "unknown handle" is a deferred design refinement.
export function NotFound({ handle }: { handle: string | null }) {
  return (
    <section className="state">
      {handle ? (
        <>
          <p className="handle">@{handle}.zk.money</p>
          <p className="muted">is not receiving payments yet.</p>
        </>
      ) : (
        <p className="muted">This page is not receiving payments.</p>
      )}
    </section>
  )
}
