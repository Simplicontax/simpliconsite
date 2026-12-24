# Deploy Simplicon Website

The site is built and ready to deploy.

## Vercel

The site is already live on Vercel, and Vercel is connected to the Git repository. Just make your changes and push them to the main branch. Vercel will automatically build and deploy the latest version, and the live site will update once the deployment is successful. No manual deployment or GoDaddy changes are needed.
## Ticket email notifications

The `/api/ticket-notification` Vercel Function sends workspace notifications after ticket, comment, assignment, or document activity. Configure these **server-only** environment variables in Vercel for Production (and Preview if you use previews):

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `SUPPORT_SMTP_PASS` for `support@simplicontax.com`
- `SUPPORT_IMAP_PASS` if the support mailbox needs a different password for inbound replies
- `SMTP_HOST`, `SMTP_PORT`, `IMAP_HOST` and `IMAP_PORT` when they differ from the provider defaults in `.env.example`
- `PORTAL_URL=https://www.simplicontax.com`

Keep mail credentials and the service-role key server-side. Apply the Supabase migrations in order, including `202612220005_support_privacy.sql`, before enabling these handlers.

Client ticket updates use the support mailbox as sender and reply address. Client activity notifications and website contact forms go only to that mailbox. The ticket reply importer requires an existing ticket number. A standalone website enquiry does not create a ticket. The escalation address appears only in the client email body and requires no Vercel setting.

Keep general contact links and organizer sign-in mail on `info@simplicontax.com`. The organizer uses `SMTP_USER`, `SMTP_FROM` and `SMTP_PASS`. Forms can use these credentials for sending if the dedicated support credentials are unavailable. Their destination stays fixed regardless of legacy `CONTACT_TO` settings.
