-- Staff read permitted metadata through the existing ticket policies.
-- Only the renderer's service account may fetch originals on their behalf.
create policy staff_cannot_fetch_originals on storage.objects
as restrictive for select to authenticated using (
  bucket_id not in ('ticket-documents','tax-organizers')
  or public.current_app_role() in ('client','admin')
);
