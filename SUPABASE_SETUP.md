# Supabase setup

1. Create a Supabase project and copy `.env.example` to `.env`.
2. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` using Project Settings → API.
3. Run the migrations in filename order in the SQL editor or with the Supabase CLI:
   - `supabase/migrations/202608200001_simplicon_workspace.sql`
   - `supabase/migrations/202608200002_expand_ticket_statuses.sql`
   - `supabase/migrations/202608200003_ticket_email_notifications.sql`
   - `supabase/migrations/202608200004_organizer_and_document_retention.sql`
   - `supabase/migrations/202608200005_user_lifecycle_and_document_delete.sql`
4. Create the admin Auth user with the email `info@simplicontax.com`, then promote that exact account once in the SQL editor:

   ```sql
   update public.profiles
   set role = 'admin'
   where id = (select id from auth.users where lower(email) = 'info@simplicontax.com');
   ```

   Confirm that exactly one row changed before opening public registration. New Auth users always start as Clients, preventing someone from gaining Admin merely by registering the admin email first.
5. Deploy the Team invitation and lifecycle functions:

   ```sh
   supabase functions deploy invite-team-member --project-ref akhspwdezqesikfzymth --use-api
   supabase functions deploy manage-team-member --project-ref akhspwdezqesikfzymth --use-api
   ```

   Ticket emails are handled by the Vercel function in `api/ticket-notification.ts` and deploy automatically with the site.
6. Add the production portal URL and `http://127.0.0.1:1221/portal.html` to Authentication → URL Configuration → Redirect URLs while testing locally.
7. Customize the Supabase Invite and Reset Password email templates with Simplicon branding.

## Google client sign-in

Authorization remains controlled by public.profiles; all newly created Google users receive the Client role, while Team accounts still require an administrator invitation.

1. In **Authentication → URL Configuration**, set the Site URL to the production website and add these Redirect URLs:
   - https://www.simplicontax.com/portal.html
   - http://127.0.0.1:1221/portal.html while testing locally
   - Add the exact Vercel preview URL only when a preview needs auth testing.
2. In **Authentication → Sign In / Providers → Google**, enable Google and enter the Web Client ID and Client Secret from Google Auth Platform. In Google, use the Supabase callback URL shown on that provider page (for this project it is https://akhspwdezqesikfzymth.supabase.co/auth/v1/callback) as an Authorized redirect URI.

The Google provider secret belongs only in Google Auth Platform and Supabase Authentication settings. Do not add it to Vite or commit it to this repository. Test with a new Client account and confirm the user appears in Portal → Users → Clients before production launch.

## Sending email from info@simplicontax.com

Authentication emails are sent by Supabase Auth, including client confirmation, password recovery, and Team invitations. For the Simplicon GoDaddy Professional Email / Titan mailbox, configure **Supabase → Authentication → SMTP Settings** with:

- Sender email: `info@simplicontax.com`
- Sender name: `Simplicon Tax Advisors`
- SMTP host: `smtpout.secureserver.net`
- SMTP port: `465`
- SMTP security: SSL/TLS
- SMTP username: `info@simplicontax.com`
- SMTP password: the mailbox password (enter it only in Supabase; never commit it to this repository)

These values apply to GoDaddy Professional Email and Professional Email powered by Titan. If the mailbox is a GoDaddy Microsoft 365 plan, use that plan's Microsoft 365 SMTP settings instead.

Vercel environment variables alone cannot change the sender for Supabase Auth emails. This section applies only to account confirmation, password recovery, and Team invitation emails. Ticket activity emails are sent directly by Vercel as described below.

## Ticket update emails

Apply `202612220005_support_privacy.sql` after the staff preview migration and release the matching portal, preview API and mail handlers together. The portal reads the scoped portal_* views. Staff see masked text and no client contact fields. Contact details embedded in documents or unusual free text may still be visible. Assistants need an admin to connect calls.

Ticket correspondence uses support@simplicontax.com as the SMTP account, From and Reply-To. Public comments from admins and reviewers go to the active client or the manual ticket address. Client portal updates route to support. Preparers stay private. Documents stay in the portal.

Set server-only SUPPORT_SMTP_PASS, SUPPORT_IMAP_PASS (defaults to the support SMTP password), SMTP_HOST, SMTP_PORT, IMAP_HOST, IMAP_PORT, TICKET_REPLY_IMAP_FOLDER (defaults to INBOX), SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and PORTAL_URL. Never expose secrets through VITE_ variables. Other site mail and Auth settings are separate.

For background delivery set a strong CRON_SECRET and schedule authenticated POST requests with an empty JSON object and Authorization Bearer CRON_SECRET to both /api/sync-ticket-replies and /api/ticket-notification every minute. The latter retries pending public staff comments from the last day. Admin sessions also check unread ticket mail. Preserve the ST ticket number and the support To header. Configure sender authentication and spam filtering at the mailbox. Optional CloudMailin forwarding uses /api/inbound-email with CLOUDMAILIN_TOKEN in the token query parameter. Test using a dedicated staging account before release.

## Access model

Apply `202612220003_internal_roles.sql` after the filing submission migration. Release the matching portal, notification and inbound email handlers and updated invite, access management and reply sync functions together. The migration needs Supabase Storage with `owner_id` and the `supabase_realtime` publication.

- New internal accounts require a matching @simplicontax.com address. Client domains remain unrestricted. Existing team members become preparers. Review existing staff addresses and roles before rollout. Historical ticket activity keeps its previous audience.
- The original info@simplicontax.com administrator remains the intake queue owner. Administrators can invite staff and promote or change other internal members under Users → Internal members. Changing roles returns affected tickets to the admin queue. The original admin and the current operator are protected from role changes.
- Assign both experts on existing tickets before new preparer work. The preparer and assigned reviewer see private comments, files and status proposals. Reviewer comments, uploads and workflow changes are visible to all ticket participants. Admins manage assignments and public activity.
- Assistants see client names and missing Level 1 and 2 questions for unsubmitted organizers. Only missing answers can be filled. Clients retain bank entry and submission.
- Read receipts are per activity and account. Opening a ticket clears its loaded notifications. Other devices receive inserts through Realtime and reload receipts on refresh.
- Clients may delete their own uploads. Admins may delete visible public documents.

- The document bucket is private. Downloads use short-lived signed URLs, uploads are capped at 50 MB, and video, executable, script, macro-enabled, and active-content file types are denied in both the browser and Storage RLS policy.

Before production launch, add malware scanning for uploaded archives and documents through a Storage webhook or scanning service. Extension and MIME blocking is defense-in-depth, not a substitute for content scanning.

The service-role/secret key is used only inside the Vercel server function and must never be added to a `VITE_` variable or the browser bundle.

## Tax organizer and 30-day document retention

The five-screen signup uses `202612210001_tax_organizer_signup.sql` and the Vercel function at `api/tax-organizer.ts`. For a test environment, use a separate Supabase project and set the server-side SMTP and Supabase variables above, along with `PORTAL_URL` and a dedicated `TAX_ORGANIZER_ENCRYPTION_KEY`. Generate a 32-byte base64 key with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"` and store it in the environment's secret manager. Keep the original key available for authorized access to tax IDs encrypted with it.

The signup API stores answers in a service-only table and emails a Supabase one-time login code. Keep the Supabase Magic Link template and SMTP configured so clients can request a fresh sign-in link from the code screen. The detailed questionnaire is available under **Getting started** after sign-in.

Apply `202612220001_tax_filing_questionnaire.sql` after the signup migration to enable the full-page questionnaire for organizer clients. Level 1 responses and completion are stored per account. The client and the active administrator can read the questionnaire through the authenticated API.

Apply `202612220002_tax_filing_submission.sql` for Levels 2–4 and ticket submission. Set a separate server-side 32-byte base64 key as `TAX_FILING_BANK_ENCRYPTION_KEY`. Bank account details are encrypted in a service-only table. The ticket contains the filing year and applicable topics. Clients upload documents to the ticket after submitting the questionnaire.

The fourth migration creates a private `tax-organizers` bucket and a singleton metadata record for the current Excel organizer. Clients and administrators can create a short-lived signed download. Active administrators can upload or replace the file from Portal → Tax organizer.

## Staff document previews

Apply `202612220004_staff_file_previews.sql` after the internal roles migration together with the portal and Node preview endpoint. The restrictive Storage policy blocks direct reads and new signed download links for team accounts in both private buckets. Previously signed URLs remain usable until they expire.

`/api/document-preview` requires `SUPABASE_URL` or `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` or `SUPABASE_ANON_KEY`, and a server-only `SUPABASE_SERVICE_ROLE_KEY`. Each page request checks the active preparer or reviewer and applies ticket document visibility under the caller's session. Assistants retain organizer-only access.

The viewer receives a rendered image per page. LibreOffice WASM renders spreadsheet cells with formatting and converts Word documents and presentations to paginated previews. Visible worksheets have tabs when their names fit the response header and large sheets are split into regions. Fonts and advanced Office features can differ from desktop Office. ZIP files show a contents list and EPUB uses text. The Node worker needs the LibreOffice WASM assets (about 247 MB uncompressed). Check the complete function size and memory limits before deploying. Encrypted, unsupported or oversized inputs can fail without a download fallback. Screenshots and copying visible pixels remain possible.

Run `node --experimental-strip-types tests/document-pages.mjs` for renderer checks or `node --experimental-strip-types tests/staff-preview.mjs` for the local sample portal at `http://127.0.0.1:4199/portal.html?role=preparer`. This preview uses mock authentication and sample files.

After running the migration, sign in as the administrator, open **Tax organizer**, and choose **Upload organizer**. This moves the live organizer workflow entirely to Supabase; the website no longer links to a public spreadsheet.

Ticket documents are eligible for permanent deletion 30 days after `closed_at`. Reopening a completed ticket clears `closed_at` and pauses the countdown. Deploy and schedule the cleanup function as follows:

1. Generate a long random retention secret and store it without committing it:

   ```sh
   supabase secrets set DOCUMENT_RETENTION_SECRET=your-long-random-secret
   ```

2. Deploy the function with its custom secret check:

   ```sh
   supabase functions deploy purge-expired-documents --no-verify-jwt
   ```

3. In Supabase Dashboard → Integrations → Cron, create a daily Edge Function job for `purge-expired-documents` using `POST` (for example, at 02:00 UTC). Add the header `x-document-retention-secret` with the same secret.

The function processes at most 1,000 eligible records per run, deletes each object through the Supabase Storage API, writes an administrator-only audit row, and then deletes its `ticket_documents` metadata. Never replace this with direct SQL deletion from `storage.objects`, because that would orphan the underlying file.

## Assigned work

Apply 202612230001_assigned_work.sql after support privacy and release the matching portal and API together. An admin sees only tickets assigned to that admin. Staff-created tickets start with their creating admin. Client requests start with the active intake admin (info@simplicontax.com, falling back to the oldest active admin). A handoff replaces that ownership with a preparer and reviewer pair or a different admin. An assigned reviewer or assigned admin can change it. A preparer can submit privately for review. A reviewer workflow update clears that submission. Client access to their own requests and assistant organizer follow-up stay separate.


### Administrator profile editing

Apply `202612230002_admin_profile_edits.sql` after the assigned work migration. The Users directory calls `/api/update-profile` with the signed-in session. Configure the same Supabase URL, public key and server-only service key as the document preview endpoint. The database checks administrator access, and the endpoint uses Supabase Auth for changes to the sign-in email. The primary intake address `info@simplicontax.com` is reserved. Direct email changes in Auth require a matching pending administrator edit. Password changes are separate.

Use the local staff preview with `?role=admin` for sample edits. The demo keeps changes in memory until the server restarts. Run `node tests/internal-roles.mjs` for database permission and synchronization checks.

### Mobile access

Apply `202612230003_desktop_staff_access.sql` after the profile migration. The portal calls `workspace_access` before restoring cached pages or loading workspace data. It uses Supabase Auth session IDs and session user agents, HTTP browser hints, and local device detection. Staff roles require an active desktop session. Admins and clients may also use mobile. Configure the public Supabase key for the Node endpoints alongside their server-only key. Device signals can be masked. If policy requires proof of managed hardware, enforce device compliance with the identity provider as well.

The staff preview accepts `?role=preparer&device=mobile` to simulate a mobile session independently of the browser window size. This flag is local to the sample server. Also test with `reviewer`, `assistant`, `admin` and `client`.

Apply `202612230004_bank_review_access.sql` after the desktop access migration. The bank detail viewer is available only to the ticket’s assigned reviewer or the admin who owns the ticket. Client questionnaire bank entry remains available.
