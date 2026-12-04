--
-- PostgreSQL database dump
--
SET statement_timeout = 0;
SELECT pg_catalog.set_config('search_path', '', false);
CREATE FUNCTION public.f() RETURNS trigger AS $$ BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql;
CREATE TABLE public.items (
    id integer NOT NULL,
    title character varying(50),
    tags text[],
    created timestamp without time zone
);
COPY public.items (id, title, tags, created) FROM stdin;
1	Hello	{a,b}	2026-01-01 10:00:00
2	Tab\there	\N	2026-02-01 00:00:00
\.
INSERT INTO public.notes (id, body) VALUES (1, 'x'::text), (2, E'it\'s');
ALTER TABLE ONLY public.items ADD CONSTRAINT items_pkey PRIMARY KEY (id);
