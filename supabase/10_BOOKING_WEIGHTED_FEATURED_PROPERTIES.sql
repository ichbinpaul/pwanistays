-- Run in the PwaniStays Supabase SQL Editor. Replaces the existing 06:00 EAT rotation.
BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE SCHEMA IF NOT EXISTS pwani_internal;
SELECT pg_advisory_xact_lock(2026111706::bigint);

ALTER TABLE public.bookings
    ADD COLUMN IF NOT EXISTS property_id uuid REFERENCES public.properties(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS bookings_property_id_idx ON public.bookings (property_id)
    WHERE property_id IS NOT NULL;

-- Backfill exact title and location matches only. Include inactive listings when
-- checking uniqueness so a historical booking cannot be assigned to a lookalike.
WITH listing_names AS (
    SELECT id, is_active,
        lower(btrim(regexp_replace(title, '[[:space:]]+', ' ', 'g'))) AS title_key,
        lower(btrim(regexp_replace(location, '[[:space:]]+', ' ', 'g'))) AS location_key
    FROM public.properties
), unique_listings AS (
    SELECT title_key, location_key, min(id::text)::uuid AS id
    FROM listing_names
    WHERE title_key NOT IN ('', 'n/a', 'na', 'no name') AND location_key <> ''
    GROUP BY title_key, location_key
    HAVING count(*) = 1 AND bool_and(is_active IS TRUE)
)
UPDATE public.bookings b
SET property_id = p.id
FROM unique_listings p
WHERE b.property_id IS NULL
    AND lower(btrim(regexp_replace(b.unit_name, '[[:space:]]+', ' ', 'g'))) = p.title_key
    AND lower(btrim(regexp_replace(b.location, '[[:space:]]+', ' ', 'g'))) = p.location_key;

CREATE OR REPLACE FUNCTION pwani_internal.rotate_featured_properties()
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
SET DateStyle = 'ISO, YMD'
SET TimeZone = 'UTC'
AS $rotation$
DECLARE
    rotation_day date := (now() AT TIME ZONE 'Africa/Nairobi')::date;
    featured_total integer;
BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(2026111706::bigint);

    WITH active AS (
        SELECT id,
            row_number() OVER (ORDER BY md5(id::text), id) - 1 AS position,
            count(*) OVER () AS inventory
        FROM public.properties
        WHERE is_active IS TRUE
    ), check_in_days AS (
        SELECT to_char(rotation_day - offset_days, 'YYYY-MM-DD') AS day
        FROM generate_series(0, 89) AS offsets(offset_days)
    ), demand AS (
        SELECT b.property_id AS id, count(*) AS stays
        FROM public.bookings b
        JOIN active a ON a.id = b.property_id
        JOIN check_in_days d ON d.day = left(b.check_in::text, 10)
        WHERE lower(btrim(regexp_replace(b.status::text, '[[:space:]]+', ' ', 'g'))) = 'complete'
        GROUP BY b.property_id
    ), weighted AS (
        -- A deterministic daily weighted draw without replacement. Each stay
        -- adds one unit of weight. The hash maps to an open (0, 1) interval.
        SELECT id
        FROM demand
        ORDER BY -ln((('x' || substr(md5(id::text || ':' || rotation_day::text), 1, 8))::bit(32)::bigint + 1)
            / 4294967297::numeric) / stays, id
        LIMIT 2
    ), discovery AS (
        SELECT a.id
        FROM active a
        WHERE NOT EXISTS (SELECT FROM weighted w WHERE w.id = a.id)
        ORDER BY mod(mod(a.position - (rotation_day - DATE '2026-01-01'), a.inventory) + a.inventory, a.inventory)
        LIMIT (SELECT 3 - count(*) FROM weighted)
    ), selected AS (
        SELECT id FROM weighted
        UNION ALL
        SELECT id FROM discovery
    ), desired AS (
        SELECT p.id, s.id IS NOT NULL AS next_featured
        FROM public.properties p
        LEFT JOIN selected s ON s.id = p.id
    )
    UPDATE public.properties p
    SET is_featured = d.next_featured
    FROM desired d
    WHERE p.id = d.id AND p.is_featured IS DISTINCT FROM d.next_featured;

    SELECT count(*)::integer INTO featured_total
    FROM public.properties
    WHERE is_active IS TRUE AND is_featured IS TRUE;
    RETURN featured_total;
END;
$rotation$;

REVOKE ALL ON FUNCTION pwani_internal.rotate_featured_properties() FROM PUBLIC, anon, authenticated;

SELECT cron.schedule(
    'pwanistays-featured-daily',
    '0 3 * * *',
    'SELECT pwani_internal.rotate_featured_properties();'
);
SELECT pwani_internal.rotate_featured_properties() AS featured_listings;

NOTIFY pgrst, 'reload schema';
COMMIT;

-- Private setup summary for staff in the SQL Editor.
SELECT count(*) FILTER (WHERE property_id IS NOT NULL) AS linked_bookings,
       count(*) FILTER (WHERE property_id IS NULL) AS unlinked_bookings
FROM public.bookings;
