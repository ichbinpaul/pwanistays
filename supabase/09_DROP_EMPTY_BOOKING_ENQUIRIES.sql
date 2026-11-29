-- Run in the PwaniStays Supabase SQL Editor after removing the Enquiries UI.
BEGIN;

DO $cleanup$
BEGIN
    IF to_regclass('public.booking_enquiries') IS NOT NULL THEN
        LOCK TABLE public.booking_enquiries IN ACCESS EXCLUSIVE MODE;

        IF EXISTS (SELECT FROM public.booking_enquiries) THEN
            RAISE EXCEPTION 'booking_enquiries contains rows. No table was dropped.';
        END IF;

        DROP TABLE public.booking_enquiries RESTRICT;
    END IF;
END;
$cleanup$;

NOTIFY pgrst, 'reload schema';
COMMIT;

SELECT to_regclass('public.booking_enquiries') IS NULL AS enquiries_table_removed;
