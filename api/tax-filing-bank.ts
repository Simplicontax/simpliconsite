import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

function respond(status: number, error?: string): Response {
  return Response.json(error ? { error } : { ok: true }, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

function bankKey(): Buffer {
  return Buffer.from(process.env.TAX_FILING_BANK_ENCRYPTION_KEY ?? '', 'base64');
}

async function revealBankDetails(admin: SupabaseClient, staffId: string, ticketId: string | null): Promise<Response> {
  if (!ticketId || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(ticketId)) {
    return respond(400, 'Select a tax filing ticket.');
  }
  const { data, error } = await admin.rpc('read_tax_filing_bank', { p_staff_id: staffId, p_ticket_id: ticketId });
  if (error) return respond(503, 'Bank details are temporarily unavailable.');
  if (!data) return respond(403, 'Bank details access denied.');
  if (data.bank_method !== 'direct_deposit') return respond(404, 'The client hasn’t provided bank details.');
  const key = bankKey();
  if (typeof data.encrypted_details !== 'string' || key.length !== 32) return respond(503, 'Bank details are temporarily unavailable.');

  const [version, iv, tag, ciphertext] = data.encrypted_details.split('.');
  if (version !== 'v1' || !iv || !tag || !ciphertext) return respond(503, 'Bank details are temporarily unavailable.');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  decipher.setAAD(Buffer.from(`tax-filing-bank:${data.client_id}`));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  const details = Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]);
  return Response.json(JSON.parse(details.toString('utf8')), { headers: { 'Cache-Control': 'no-store' } });
}

export default {
  async fetch(request: Request): Promise<Response> {
    if (!['GET', 'POST'].includes(request.method)) return respond(405, 'Method not allowed.');
    if (request.method === 'POST' && request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
      return respond(415, 'Submit bank details as JSON.');
    }
    const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) return respond(401, 'Sign in to continue.');
    const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !serviceKey) return respond(503, 'Bank details are temporarily unavailable.');

    try {
      const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
      const { data, error } = await admin.auth.getUser(token);
      if (error || !data.user) return respond(401, 'Sign in to continue.');
      if (request.method === 'GET') {
        const publicKey=process.env.VITE_SUPABASE_PUBLISHABLE_KEY||process.env.SUPABASE_ANON_KEY;
        if(!publicKey)return respond(503,'Bank details are temporarily unavailable.');
        const caller=createClient(url,publicKey,{
          auth:{persistSession:false,autoRefreshToken:false},
          global:{headers:{Authorization:'Bearer '+token,'User-Agent':request.headers.get('user-agent')||''}},
        });
        const access=await caller.rpc('workspace_access',{mobile:request.headers.get('sec-ch-ua-mobile')==='?1'});
        const reviewer=access.data==='team'&&(await caller.rpc('my_staff_role')).data==='reviewer';
        if(access.error||(access.data!=='admin'&&!reviewer))return respond(403,'Bank details access denied.');
        return await revealBankDetails(admin, data.user.id, new URL(request.url).searchParams.get('ticket'));
      }
      const raw = await request.text();
      if (raw.length > 2048) return respond(400, 'Check your bank details.');
      const body: unknown = JSON.parse(raw);
      if (!body || typeof body !== 'object') return respond(400, 'Check your bank details.');
      const fields = body as Record<string, unknown>;
      const clientId = data.user.id;
      if (fields.clientId !== clientId) return respond(403, 'Questionnaire access denied.');

      let encrypted: string | null = null;
      if (fields.method === 'direct_deposit') {
        const bankName = typeof fields.bankName === 'string' ? fields.bankName.trim() : '';
        const { accountType, routingNumber, accountNumber } = fields;
        if (!bankName || bankName.length > 120 || (accountType !== 'checking' && accountType !== 'savings')
          || typeof routingNumber !== 'string' || !/^[0-9]{9}$/.test(routingNumber) || /^0+$/.test(routingNumber)
          || typeof accountNumber !== 'string' || !/^[A-Z0-9-]{1,17}$/i.test(accountNumber) || !/[A-Z0-9]/i.test(accountNumber)) {
          return respond(400, 'Check your bank name, account type, routing number, and account number.');
        }
        const routingTotal = [...routingNumber].reduce((total, digit, index) => total + Number(digit) * [3, 7, 1][index % 3], 0);
        if (routingTotal % 10 !== 0) return respond(400, 'Enter a valid nine-digit routing number.');

        const key = bankKey();
        if (key.length !== 32) return respond(503, 'Bank details are temporarily unavailable.');
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, iv);
        cipher.setAAD(Buffer.from(`tax-filing-bank:${clientId}`));
        const details = JSON.stringify({ bankName, accountType, routingNumber, accountNumber });
        const ciphertext = Buffer.concat([cipher.update(details, 'utf8'), cipher.final()]);
        encrypted = ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
      } else if (fields.method !== 'later') {
        return respond(400, 'Choose how to provide your bank details.');
      }

      const saved = await admin.rpc('save_tax_filing_bank', {
        p_client_id: clientId,
        p_method: fields.method,
        p_encrypted_details: encrypted,
      });
      if (saved.error) return saved.error.code === '42501'
        ? respond(403, 'Bank details are unavailable for this questionnaire.')
        : respond(503, 'We couldn’t save your bank details. Please try again.');
      return respond(200);
    } catch (error) {
      return request.method === 'POST' && error instanceof SyntaxError ? respond(400, 'Check your bank details.')
        : respond(503, 'We couldn’t save your bank details. Please try again.');
    }
  },
};
