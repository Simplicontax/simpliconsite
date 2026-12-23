import { createCipheriv, createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { createClient } from '@supabase/supabase-js';
import nodemailer from 'nodemailer';

const fieldLimits = {
  submissionId: 36,
  firstName: 100,
  lastName: 100,
  visaStatus: 100,
  dateOfBirth: 10,
  occupation: 120,
  maritalStatus: 20,
  filingAddress: 500,
  mailingAddress: 500,
  taxIdType: 4,
  taxId: 11,
  email: 254,
  countryCode: 4,
  phone: 24,
};

const retryMessage = 'We could not submit your organizer. Please try again.';

function readAnswers(input: unknown) {
  if (!input || typeof input !== 'object') return null;
  const body = input as Record<string, unknown>;
  const fields = Object.keys(fieldLimits) as (keyof typeof fieldLimits)[];
  const answers = {} as Record<keyof typeof fieldLimits, string>;
  for (const field of fields) {
    const raw = body[field];
    if (typeof raw !== 'string') return null;
    const value = raw.trim();
    if (!value || value.length > fieldLimits[field] || value.includes('\0')) return null;
    answers[field] = value;
  }

  const { submissionId, dateOfBirth, maritalStatus, taxIdType, taxId, countryCode, phone } = answers;
  const birthDate = new Date(dateOfBirth);
  const nationalNumber = phone.replace(/\D/g, '');
  answers.email = answers.email.toLowerCase();
  if (!/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(submissionId)
    || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/i.test(answers.email)
    || !/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth) || !Number.isFinite(birthDate.getTime())
    || birthDate.toISOString().slice(0, 10) !== dateOfBirth || dateOfBirth < '1900-01-01' || birthDate > new Date()
    || !['Single', 'Married', 'Separated', 'Divorced', 'Widowed', 'Other'].includes(maritalStatus)
    || !['SSN', 'ITIN'].includes(taxIdType) || !/^(?:\d{9}|\d{3}-\d{2}-\d{4})$/.test(taxId)
    || !/^\+[1-9]\d{0,2}$/.test(countryCode) || !/^[0-9 ()-]+$/.test(phone)
    || nationalNumber.length < 4 || countryCode.length - 1 + nationalNumber.length > 15) return null;

  answers.taxId = taxId.replace(/-/g, '');
  answers.phone = nationalNumber;
  return answers;
}

function encryptTaxId(taxId: string, submissionId: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(submissionId));
  const ciphertext = Buffer.concat([cipher.update(taxId, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
}

function respond(status: number, error?: string): Response {
  return Response.json(error ? { error } : { ok: true }, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export default {
  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'POST') return respond(405, 'Method not allowed.');
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
      return respond(415, 'Submit the organizer as JSON.');
    }
    const answers = await request.text().then(text => text.length <= 8192 ? readAnswers(JSON.parse(text)) : null).catch(() => null);
    if (!answers) return respond(400, 'Check your organizer answers and try again.');

    const supabaseUrl = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const smtpPass = process.env.SMTP_PASS;
    const encryptionKey = Buffer.from(process.env.TAX_ORGANIZER_ENCRYPTION_KEY ?? '', 'base64');
    if (!supabaseUrl || !serviceKey || !smtpPass || encryptionKey.length !== 32) {
      return respond(503, 'The Tax Organizer is temporarily unavailable.');
    }

    const { submissionId, email, taxId, ...organizer } = answers;
    // Vercel supplies this header at the edge. Other hosts share a fallback quota.
    const forwardedIp = request.headers.get('x-vercel-forwarded-for')?.trim() ?? '';
    const source = isIP(forwardedIp) ? forwardedIp : 'unknown';
    const sourceKey = createHmac('sha256', encryptionKey).update(source).digest('hex');
    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    let releaseLease = false;
    let mailAccepted = false;
    try {
      const claim = await admin.rpc('claim_tax_organizer_signup', {
        p_id: submissionId,
        p_email: email,
        p_answers: { ...organizer, encryptedTaxId: encryptTaxId(taxId, submissionId, encryptionKey) },
        p_source_key: sourceKey,
      });
      if (claim.error) return respond(503, retryMessage);
      if (claim.data === 'limited') return respond(429, 'Too many attempts. Please try again later.');
      if (claim.data === 'accepted') return respond(200);
      if (claim.data === 'busy') return respond(409, 'Your organizer is being processed. Please try again shortly.');
      if (claim.data !== 'create' && claim.data !== 'deliver') return respond(503, retryMessage);
      releaseLease = true;

      if (claim.data === 'create') {
        const { error } = await admin.auth.admin.createUser({
          email,
          email_confirm: false,
          user_metadata: { full_name: `${organizer.firstName} ${organizer.lastName}` },
          app_metadata: { tax_organizer_signup: submissionId },
        });
        if (error?.code === 'email_exists') {
          await admin.from('tax_organizer_signups').delete().eq('id', submissionId).eq('email', email).is('user_id', null);
          return respond(200);
        }
        if (error) return respond(503, retryMessage);
      }
      const saved = await admin.from('tax_organizer_signups').select('user_id').eq('id', submissionId).eq('email', email).single();
      if (saved.error || !saved.data.user_id) return respond(503, retryMessage);
      const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email });
      if (error || data.user.id !== saved.data.user_id || !data.properties.email_otp) return respond(503, retryMessage);

      const port = Number(process.env.SMTP_PORT ?? 465);
      const smtp = nodemailer.createTransport({
        host: process.env.SMTP_HOST ?? 'smtpout.secureserver.net',
        port,
        secure: port === 465,
        requireTLS: port !== 465,
        auth: { user: process.env.SMTP_USER ?? 'info@simplicontax.com', pass: smtpPass },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000,
      });
      const from = process.env.SMTP_FROM ?? 'info@simplicontax.com';
      const signInUrl = new URL('/portal?mode=code', process.env.PORTAL_URL ?? 'https://www.simplicontax.com');
      const receipt = await smtp.sendMail({
        from: { name: 'Simplicon Tax Advisors', address: from },
        to: { name: '', address: email },
        subject: 'We received your Simplicon Tax Organizer',
        text: [
          'Thank you for completing the first part of your Simplicon Tax Organizer.',
          '',
          `Your one-time login code is ${data.properties.email_otp}.`,
          `Enter it with your email address at ${signInUrl.toString()}.`,
          '',
          'If you did not submit a Tax Organizer, you can ignore this email.',
        ].join('\n'),
      });
      if (!receipt.accepted.length) return respond(503, retryMessage);
      mailAccepted = true;
      const { error: saveError } = await admin.from('tax_organizer_signups')
        .update({ acknowledged_at: new Date().toISOString(), lease_until: null })
        .eq('id', submissionId).eq('email', email);
      if (saveError) console.error('Tax Organizer acknowledgement timestamp could not be saved.');
      return respond(200);
    } catch {
      return mailAccepted ? respond(200) : respond(503, retryMessage);
    } finally {
      if (releaseLease && !mailAccepted) {
        await admin.from('tax_organizer_signups').update({ lease_until: null })
          .eq('id', submissionId).eq('email', email).is('acknowledged_at', null);
      }
    }
  },
};
