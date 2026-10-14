-- Invite codes and the referrals they earn. Subjects are lowercased bootstrap addresses, the
-- subject the credential gate recovers. One code per subject; one referral per invitee, and the
-- first attribution stands.
CREATE TABLE IF NOT EXISTS invite_codes (
  code       TEXT PRIMARY KEY,
  subject    TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS referrals (
  invited_subject TEXT PRIMARY KEY,
  code            TEXT NOT NULL REFERENCES invite_codes (code),
  inviter_subject TEXT NOT NULL,
  attributed_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  credited_at     TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS referrals_inviter_idx ON referrals (inviter_subject);
