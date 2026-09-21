-- Reduced grants issued before ticket binding existed, and the tickets that paid for them.
-- Attribution: a live reduced grant that cites no ticket, on a name a ticket's subject claimed
-- (domain_claims) or reserved under its bootstrap key, is that subject's slot. It is bound when the
-- subject holds exactly one ticket and one such grant, and inherits the latest NameClaim deadline
-- issued for the name, so an authorization still usable after the hold is honoured. Every other
-- pre-existing ticket without a live bound grant is `unreconciled`: the claim ledger and the
-- reservations are swept after their deadlines, so a missing attribution row is no evidence that a
-- ticket was never spent. Such a ticket may still adopt a reduced grant it re-signs (which binds it
-- and clears the mark) but never opens a fresh slot; an operator clears the mark for a ticket shown
-- never to have signed.
--
-- Re-run-safe via migrate.ts's skip heuristic: the first ADD COLUMN has no IF NOT EXISTS, so a
-- second run fails with "already exists" and the whole file, backfill included, is skipped.
ALTER TABLE golden_tickets ADD COLUMN unreconciled BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TEMP TABLE pre_binding_slots ON COMMIT DROP AS
  SELECT DISTINCT t.subject, g.name_hash
    FROM golden_tickets t
    JOIN terms_grants g ON g.reduced AND g.retired_at IS NULL AND g.ticket_nullifier IS NULL
   WHERE EXISTS (
           SELECT 1 FROM domain_claims c
            WHERE c.name_hash = g.name_hash AND lower(c.key_id) = 'bootstrap-key:' || t.subject)
      OR EXISTS (
           SELECT 1 FROM name_reservations r
            WHERE r.name_hash = g.name_hash AND lower(r.key_id) = 'bootstrap-key:' || t.subject);

UPDATE terms_grants g
   SET ticket_nullifier = t.nullifier
  FROM pre_binding_slots s
  JOIN golden_tickets t ON t.subject = s.subject
 WHERE g.name_hash = s.name_hash
   AND (SELECT count(*) FROM golden_tickets t2 WHERE t2.subject = s.subject) = 1
   AND (SELECT count(*) FROM pre_binding_slots s2 WHERE s2.subject = s.subject) = 1;

UPDATE terms_grants g
   SET last_deadline = c.deadline
  FROM (SELECT name_hash, max(deadline) AS deadline
          FROM domain_claims WHERE status = 'issued' GROUP BY name_hash) c
 WHERE g.name_hash = c.name_hash
   AND g.ticket_nullifier IS NOT NULL AND g.retired_at IS NULL AND g.last_deadline IS NULL;

UPDATE golden_tickets t
   SET unreconciled = TRUE
 WHERE NOT EXISTS (
         SELECT 1 FROM terms_grants g
          WHERE g.ticket_nullifier = t.nullifier AND g.retired_at IS NULL);
