-- The X/OAuth sign-in gate is removed (registration-fee.md: X does not work on mobile web, handles
-- reject ENS's underscore, and the passkey ceremony replaces it as the identity gate). Drops both
-- tables 004 created and the bound_name column 010 added to x_sessions.
DROP TABLE IF EXISTS x_sessions;
DROP TABLE IF EXISTS x_oauth_handshakes;
