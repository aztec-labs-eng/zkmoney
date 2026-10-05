create unique index "user_handle_ci_uq" on "user" (lower("handle")) where "handle" is not null;
