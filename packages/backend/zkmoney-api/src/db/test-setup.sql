-- Applied by db-migration-check.sh before migrating, standing in for the roles
-- rds-bootstrap.sh creates master-side. Without it, 0001's grant block takes its
-- role-absent branch and the privilege boundary is never exercised.
CREATE ROLE zkmoney_reporting NOLOGIN;
