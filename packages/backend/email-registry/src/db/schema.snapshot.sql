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
CREATE TABLE public.jwk_ids (
    id integer NOT NULL,
    network_id character varying(255) NOT NULL,
    jwk_id character varying(66) NOT NULL,
    last_updated timestamp without time zone DEFAULT now() NOT NULL
);
CREATE SEQUENCE public.jwk_ids_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE public.jwk_ids_id_seq OWNED BY public.jwk_ids.id;
ALTER TABLE ONLY public.jwk_ids ALTER COLUMN id SET DEFAULT nextval('public.jwk_ids_id_seq'::regclass);
ALTER TABLE ONLY public.jwk_ids
    ADD CONSTRAINT jwk_ids_pkey PRIMARY KEY (id);
CREATE UNIQUE INDEX jwk_network_id_idx ON public.jwk_ids USING btree (network_id, jwk_id);
