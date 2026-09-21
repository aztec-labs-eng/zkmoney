-- Reduced grants issued before ticket binding existed. A live reduced grant that cites no ticket, on
-- a name a ticket's subject claimed or reserved under its bootstrap key, is that subject's slot:
-- bound here when the subject holds exactly one ticket and one such grant. A subject whose slots
-- cannot be attributed that way has every ticket marked `unreconciled`: such a ticket may still
-- adopt a reduced grant it re-signs (which binds it and clears the mark) but never opens a fresh
-- slot, so no ticket buys a second one. Tickets with no attributable grant were never spent and
-- stay reconciled.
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

UPDATE golden_tickets t
   SET unreconciled = TRUE
 WHERE EXISTS (SELECT 1 FROM pre_binding_slots s WHERE s.subject = t.subject)
   AND NOT EXISTS (
         SELECT 1 FROM terms_grants g
          WHERE g.ticket_nullifier = t.nullifier AND g.retired_at IS NULL);
