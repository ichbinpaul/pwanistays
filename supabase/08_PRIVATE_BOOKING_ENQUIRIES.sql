-- Install the Enquiries tab after 02_ADMIN_BOOKINGS_REQUIRES_UID.sql.
BEGIN;

CREATE TABLE IF NOT EXISTS public.booking_enquiries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reference text UNIQUE CHECK (reference ~ '^PSQ-[0-9A-F]{12}$'),
    received_on date NOT NULL DEFAULT ((now() AT TIME ZONE 'Africa/Nairobi')::date),
    guest_name text NOT NULL DEFAULT '' CHECK (char_length(guest_name) <= 120),
    source text NOT NULL CHECK (source IN ('Website', 'WhatsApp', 'Referral', 'Social media', 'Other')),
    area text NOT NULL DEFAULT '' CHECK (char_length(area) <= 80),
    property_paths text[] NOT NULL DEFAULT '{}' CHECK (
        array_position(property_paths, NULL) IS NULL AND (
            cardinality(property_paths) = 0 OR
            array_to_string(property_paths, ',') ~ '^/stays/[a-z0-9-]{1,64}/(,/stays/[a-z0-9-]{1,64}/){0,4}$'
        )
    ),
    check_in date,
    check_out date,
    guests smallint CHECK (guests BETWEEN 1 AND 100),
    stage text NOT NULL DEFAULT 'New' CHECK (stage IN ('New', 'Quoted', 'Closed')),
    booking_id text UNIQUE REFERENCES public.bookings(id) ON DELETE SET NULL,
    notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 1200),
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    CHECK ((check_in IS NULL AND check_out IS NULL) OR
           (check_in IS NOT NULL AND check_out IS NOT NULL AND check_out > check_in))
);

CREATE INDEX IF NOT EXISTS booking_enquiries_received_idx ON public.booking_enquiries (received_on DESC, id);

ALTER TABLE public.booking_enquiries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.booking_enquiries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.booking_enquiries TO authenticated;

DROP POLICY IF EXISTS enquiries_admin_gate ON public.booking_enquiries;
CREATE POLICY enquiries_admin_gate ON public.booking_enquiries
    AS RESTRICTIVE FOR ALL TO authenticated
    USING ((SELECT public.is_pwanistays_admin()))
    WITH CHECK ((SELECT public.is_pwanistays_admin()));

DROP POLICY IF EXISTS enquiries_admin_access ON public.booking_enquiries;
CREATE POLICY enquiries_admin_access ON public.booking_enquiries
    FOR ALL TO authenticated
    USING ((SELECT public.is_pwanistays_admin()))
    WITH CHECK ((SELECT public.is_pwanistays_admin()));

NOTIFY pgrst, 'reload schema';
COMMIT;
