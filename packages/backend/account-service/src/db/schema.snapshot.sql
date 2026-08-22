SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;
SET default_tablespace = '';
SET default_table_access_method = heap;
CREATE TABLE public.app_attest_keys (
    key_id text NOT NULL,
    public_key text NOT NULL,
    counter bigint DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.domain_claims (
    key_id text NOT NULL,
    name_hash bytea NOT NULL,
    user_address bytea NOT NULL,
    nonce numeric NOT NULL,
    deadline bigint NOT NULL,
    status text NOT NULL,
    signature bytea,
    attempts integer DEFAULT 0 NOT NULL,
    lease_expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.rate_limit_counters (
    namespace text NOT NULL,
    key_hash bytea NOT NULL,
    hits integer NOT NULL,
    expires_at timestamp with time zone NOT NULL
);
CREATE TABLE public.schema_migrations (
    name text NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.sponsorship_quota (
    subject text NOT NULL,
    account bytea NOT NULL,
    nonce numeric NOT NULL,
    lease_id uuid NOT NULL,
    granted_at timestamp with time zone NOT NULL,
    sponsored_at timestamp with time zone
);
CREATE TABLE public.x_oauth_handshakes (
    state text NOT NULL,
    code_verifier text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.x_sessions (
    session_id text NOT NULL,
    subject text NOT NULL,
    public_key jsonb NOT NULL,
    counter bigint DEFAULT 0 NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    bound_name bytea NOT NULL
);
ALTER TABLE ONLY public.app_attest_keys
    ADD CONSTRAINT app_attest_keys_pkey PRIMARY KEY (key_id);
ALTER TABLE ONLY public.domain_claims
    ADD CONSTRAINT domain_claims_pkey PRIMARY KEY (key_id, name_hash);
ALTER TABLE ONLY public.rate_limit_counters
    ADD CONSTRAINT rate_limit_counters_pkey PRIMARY KEY (namespace, key_hash);
ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (name);
ALTER TABLE ONLY public.sponsorship_quota
    ADD CONSTRAINT sponsorship_quota_pkey PRIMARY KEY (subject, account, nonce);
ALTER TABLE ONLY public.x_oauth_handshakes
    ADD CONSTRAINT x_oauth_handshakes_pkey PRIMARY KEY (state);
ALTER TABLE ONLY public.x_sessions
    ADD CONSTRAINT x_sessions_pkey PRIMARY KEY (session_id);
CREATE INDEX rate_limit_counters_expires_idx ON public.rate_limit_counters USING btree (expires_at);
CREATE INDEX sponsorship_quota_subject_granted_idx ON public.sponsorship_quota USING btree (subject, granted_at);
CREATE INDEX sponsorship_quota_unsettled_granted_idx ON public.sponsorship_quota USING btree (granted_at) WHERE (sponsored_at IS NULL);
CREATE INDEX x_oauth_handshakes_expires_at_idx ON public.x_oauth_handshakes USING btree (expires_at);
CREATE INDEX x_sessions_expires_at_idx ON public.x_sessions USING btree (expires_at);
CREATE INDEX x_sessions_subject_idx ON public.x_sessions USING btree (subject);
