-- The ids of bug reports sent from the wallet, so the wallet can later ask which of its reports are
-- fixed. The report itself travels only by email; nothing else about it is stored. No
-- zkmoney_reporting grant: that role reads only the k-anonymous views.
CREATE TABLE IF NOT EXISTS bug_reports (
  id         TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  fixed_at   TIMESTAMPTZ
);
