-- Run once in the PwaniStays SQL Editor after Booking Manager's admin setup.
BEGIN;

CREATE TABLE IF NOT EXISTS public.property_upload_drafts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id),
    title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
    area text NOT NULL CHECK (char_length(btrim(area)) BETWEEN 1 AND 80),
    notes text NOT NULL CHECK (char_length(btrim(notes)) BETWEEN 1 AND 2000),
    caption text NOT NULL CHECK (char_length(btrim(caption)) BETWEEN 1 AND 3500),
    files jsonb NOT NULL CHECK (jsonb_typeof(files) = 'object' AND files <> '{}'::jsonb),
    created_at timestamptz NOT NULL DEFAULT now(),
    ready_at timestamptz
);

CREATE INDEX IF NOT EXISTS property_upload_drafts_owner_created_idx
    ON public.property_upload_drafts (created_by, created_at DESC);

ALTER TABLE public.property_upload_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.property_upload_drafts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT (id, title, area, notes, caption, files), UPDATE (title, area, notes, caption)
    ON public.property_upload_drafts TO authenticated;

DROP POLICY IF EXISTS property_upload_owner_gate ON public.property_upload_drafts;
CREATE POLICY property_upload_owner_gate ON public.property_upload_drafts
    AS RESTRICTIVE FOR ALL TO authenticated
    USING ((SELECT public.is_pwanistays_admin()) AND created_by = (SELECT auth.uid()))
    WITH CHECK ((SELECT public.is_pwanistays_admin()) AND created_by = (SELECT auth.uid()));

DROP POLICY IF EXISTS property_upload_owner_access ON public.property_upload_drafts;
CREATE POLICY property_upload_owner_access ON public.property_upload_drafts
    FOR ALL TO authenticated USING (true) WITH CHECK (true);

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('pwani-property-drafts', 'pwani-property-drafts', false, 52428800,
    ARRAY['image/jpeg','image/png','image/webp','image/avif','image/gif','image/heic','image/heif'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS property_upload_objects_anon_gate ON storage.objects;
CREATE POLICY property_upload_objects_anon_gate ON storage.objects
    AS RESTRICTIVE FOR ALL TO anon
    USING (bucket_id <> 'pwani-property-drafts')
    WITH CHECK (bucket_id <> 'pwani-property-drafts');

DROP POLICY IF EXISTS property_upload_objects_read_gate ON storage.objects;
CREATE POLICY property_upload_objects_read_gate ON storage.objects
    AS RESTRICTIVE FOR SELECT TO authenticated USING (
        bucket_id <> 'pwani-property-drafts' OR EXISTS (
            SELECT 1 FROM public.property_upload_drafts d
            WHERE name = d.created_by::text || '/' || d.id::text || '/' || split_part(name, '/', 3)
              AND d.files ? split_part(name, '/', 3)
        )
    );

DROP POLICY IF EXISTS property_upload_objects_read ON storage.objects;
CREATE POLICY property_upload_objects_read ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'pwani-property-drafts');

DROP POLICY IF EXISTS property_upload_objects_insert_gate ON storage.objects;
CREATE POLICY property_upload_objects_insert_gate ON storage.objects
    AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (
        bucket_id <> 'pwani-property-drafts' OR EXISTS (
            SELECT 1 FROM public.property_upload_drafts d
            WHERE name = d.created_by::text || '/' || d.id::text || '/' || split_part(name, '/', 3)
              AND d.ready_at IS NULL
              AND split_part(name, '/', 3) ~ '^[0-9]{6,}[.](jpg|png|webp|avif|gif|heic|heif)$'
              AND d.files ? split_part(name, '/', 3)
        )
    );

DROP POLICY IF EXISTS property_upload_objects_insert ON storage.objects;
CREATE POLICY property_upload_objects_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'pwani-property-drafts');

DROP POLICY IF EXISTS property_upload_objects_update_gate ON storage.objects;
CREATE POLICY property_upload_objects_update_gate ON storage.objects
    AS RESTRICTIVE FOR UPDATE TO authenticated
    USING (bucket_id <> 'pwani-property-drafts')
    WITH CHECK (bucket_id <> 'pwani-property-drafts');

DROP POLICY IF EXISTS property_upload_objects_delete_gate ON storage.objects;
CREATE POLICY property_upload_objects_delete_gate ON storage.objects
    AS RESTRICTIVE FOR DELETE TO authenticated USING (bucket_id <> 'pwani-property-drafts');

CREATE OR REPLACE FUNCTION public.finish_property_upload(draft_id uuid)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
    draft public.property_upload_drafts;
BEGIN
    IF NOT public.is_pwanistays_admin() THEN
        RAISE EXCEPTION 'Uploader access is required' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO draft FROM public.property_upload_drafts
    WHERE id = draft_id AND created_by = auth.uid()
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Upload draft not found' USING ERRCODE = '42501';
    END IF;
    IF draft.ready_at IS NOT NULL THEN
        RETURN draft.ready_at;
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_each(draft.files) AS f(key, value)
        WHERE key !~ '^[0-9]{6,}[.](jpg|png|webp|avif|gif|heic|heif)$'
           OR NOT EXISTS (
                SELECT 1 FROM storage.objects o
                WHERE o.bucket_id = 'pwani-property-drafts'
                  AND o.name = draft.created_by::text || '/' || draft.id::text || '/' || f.key
                  AND o.metadata->>'size' = f.value->>'size'
                  AND o.metadata->>'mimetype' = f.value->>'mime'
           )
    ) THEN
        RAISE EXCEPTION 'Some originals are still missing or did not match the draft';
    END IF;

    UPDATE public.property_upload_drafts
    SET ready_at = now()
    WHERE id = draft_id
    RETURNING ready_at INTO draft.ready_at;
    RETURN draft.ready_at;
END;
$$;

REVOKE ALL ON FUNCTION public.finish_property_upload(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_property_upload(uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
