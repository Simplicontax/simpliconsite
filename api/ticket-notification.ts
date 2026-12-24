import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@supabase/supabase-js';
import nodemailer from 'nodemailer';
import process from 'node:process';

type Role = 'admin' | 'team' | 'client';
type Profile = { id: string; email: string; full_name: string; role: Role; staff_role: string|null; active: boolean };
type Ticket = { id: string; ticket_number: string; subject: string; country: string; tax_year: number; status: string; priority: string; requester_id: string; reviewer_id: string | null; assigned_to: string | null };
type EmailEvent = { id: string; ticket_id: string; actor_id: string; event_type: string; detail: string; created_at: string; attempts: number };
const support = 'support@simplicontax.com';
const eventLabels: Record<string, string> = {
  ticket_created: 'New client request',
  comment_added: 'New message',
  document_uploaded: 'Document uploaded',
  assignment_changed: 'Assignment updated',
  workflow_changed: 'Workflow status updated',
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[c]!);
}

function titleCase(value: string): string {
  return value.replace(/_/g, ' ').replace(/\b\w/g, (letter: string) => letter.toUpperCase());
}

function smtpFailureDetail(error: unknown): string {
  const e = error as { code?: string; responseCode?: number } | null;
  if (e?.code === 'EAUTH' || e?.responseCode === 535) return 'SMTP login was rejected. Verify support mailbox credentials.';
  if (e?.code === 'ESOCKET' || e?.code === 'ECONNECTION' || e?.code === 'ETIMEDOUT') return 'Could not connect to SMTP server. Verify SMTP_HOST and SMTP_PORT.';
  if (e?.code === 'EENVELOPE') return 'SMTP rejected sender address. Verify support mailbox permissions.';
  return 'SMTP provider rejected the message. Review Vercel Function logs.';
}

function renderEmail(ticket: Ticket, event: EmailEvent, actor: Profile, recipient: Profile, portalUrl: string, seq: string): { subject: string; html: string; text: string } {
  const label = eventLabels[event.event_type] ?? 'Ticket updated';
  const subject = ticket.ticket_number + ' · ' + label + ' #' + seq;
  const safeDetail = escapeHtml(event.detail).replace(/\n/g, '<br>');
  const siteUrl = portalUrl.replace(/\/$/, '');
  const ticketUrl = siteUrl + '/portal.html?ticket=' + encodeURIComponent(ticket.id);
  const logoUrl = siteUrl + '/simplicon-logo-transparent.png';
  const replyInstructions = recipient.role === 'client'
    ? 'Reply to this email without changing the subject to add a message to your ticket. You can also respond in your secure workspace.'
    : 'Open the secure workspace to respond to this ticket.';
  const escalation = recipient.role === 'client'
    ? 'To escalate this ticket, please reply to this email and add filings@simplicontax.com to Cc.'
    : '';
  const html = '<!doctype html><html><body style="margin:0;background:#f3f7f8;font-family:Arial,Helvetica,sans-serif;color:#183c47">' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:36px 12px"><tr><td align="center">' +
    '<table role="presentation" width="620" cellspacing="0" cellpadding="0" style="width:100%;max-width:620px;background:#fff;border:1px solid #d9e6e5;border-radius:18px;overflow:hidden">' +
    '<tr><td style="padding:20px 30px;background:#0c4d58"><table role="presentation" cellspacing="0" cellpadding="0"><tr><td style="width:72px;height:72px;border-radius:36px;background:#ffffff;text-align:center;vertical-align:middle"><img src="' + escapeHtml(logoUrl) + '" width="56" alt="Simplicon Tax Advisors" style="display:inline-block;width:56px;max-width:56px;height:auto;border:0"></td></tr></table></td></tr>' +
    '<tr><td style="height:5px;background:#16a184;font-size:0;line-height:0">&nbsp;</td></tr>' +
    '<tr><td style="padding:34px 30px 28px"><div style="font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#11786d">' + escapeHtml(label) + '</div>' +
    '<h1 style="margin:12px 0 8px;font-size:27px;line-height:1.25;color:#123846">Hello ' + escapeHtml(recipient.full_name || 'there') + ',</h1>' +
    '<p style="margin:0 0 24px;font-size:15px;line-height:1.65;color:#587078">There is an update in your secure Simplicon Tax workspace.</p>' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #dce9e8;border-radius:12px;background:#f8fbfb"><tr><td style="padding:17px 18px;border-bottom:1px solid #dce9e8;font-size:15px;line-height:1.45;color:#173f4d"><strong>' + escapeHtml(ticket.ticket_number) + '</strong><br><span style="color:#5d747b">' + escapeHtml(ticket.subject) + '</span></td></tr><tr><td style="padding:13px 18px;font-size:12px;line-height:1.55;color:#60777e">' + escapeHtml(ticket.country) + ' &nbsp;•&nbsp; Tax year ' + ticket.tax_year + ' &nbsp;•&nbsp; ' + escapeHtml(titleCase(ticket.status)) + ' &nbsp;•&nbsp; ' + escapeHtml(ticket.priority) + ' priority</td></tr></table>' +
    '<div style="margin:22px 0 25px;padding:18px 18px 18px 20px;border-left:4px solid #16a184;border-radius:4px 10px 10px 4px;background:#eff8f6;font-size:15px;line-height:1.65;color:#294c57">' + safeDetail + '</div>' +
    '<p style="margin:0 0 23px;font-size:12px;line-height:1.6;color:#71868c">Updated by ' + escapeHtml(actor.full_name || 'A Simplicon Tax team member') + ' on ' + new Date(event.created_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC.</p>' +
    '<a href="' + escapeHtml(ticketUrl) + '" style="display:inline-block;padding:13px 20px;border-radius:8px;background:#117d70;color:#fff;text-decoration:none;font-size:14px;font-weight:700">Open secure workspace</a>' +
    '<p style="margin:22px 0 0;font-size:13px;line-height:1.65;color:#45616a">' + replyInstructions + '</p>' +
    (escalation ? '<p style="margin:10px 0 0;font-size:13px;line-height:1.65;color:#45616a">' + escalation + '</p>' : '') +
    '<p style="margin:18px 0 0;font-size:12px;line-height:1.6;color:#71868c">For your privacy, documents are never attached to notification emails.</p></td></tr>' +
    '<tr><td style="padding:18px 30px;background:#f7faf9;border-top:1px solid #dce9e8;font-size:11px;line-height:1.6;color:#71868c">Simplicon Tax Advisors · Secure tax support for the U.S. and India<br><a href="' + escapeHtml(siteUrl) + '" style="color:#11786d;text-decoration:none">' + escapeHtml(siteUrl.replace(/^https?:\/\//, '')) + '</a></td></tr></table></td></tr></table></body></html>';
  const text = 'Simplicon Tax Advisors\n\n' + label + '\n\nHello ' + (recipient.full_name || 'there') + ',\n\n' + ticket.ticket_number + ' · ' + ticket.subject + '\n' + ticket.country + ' · Tax year ' + ticket.tax_year + ' · ' + titleCase(ticket.status) + ' · ' + ticket.priority + ' priority\n\n' + event.detail + '\n\nOpen your secure workspace: ' + ticketUrl + '\n\n' +
    replyInstructions + (escalation ? '\n\n' + escalation : '') + '\n\nFor your privacy, documents are not attached to notification emails.';
  return { subject, html, text };
}
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'authorization, x-client-info, apikey, content-type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const supabaseUrl = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
    const smtpHost = process.env.SMTP_HOST ?? 'smtpout.secureserver.net';
    const smtpPort = Number(process.env.SMTP_PORT ?? '465');
    const smtpUser = support;
    const smtpPass = process.env.SUPPORT_SMTP_PASS || (process.env.SMTP_USER === support ? process.env.SMTP_PASS : undefined);
    const smtpFrom = support;
    const ticketReplyTo = support;
    const portalUrl = process.env.PORTAL_URL ?? 'https://www.simplicontax.com';
    if (!supabaseUrl || !serviceRoleKey) throw new Error('Server-side Supabase credentials are not configured');
    if (!smtpPass) throw new Error('Support mailbox is not configured');

    const authorization = req.headers['authorization'] as string | undefined;
    if (!authorization) throw new Error('Missing authorization');
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const scheduled = !!process.env.CRON_SECRET && authorization === 'Bearer ' + process.env.CRON_SECRET;
    let { ticketId } = body ?? {};
    const adminClient = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });
    let actorId:string;
    if (scheduled) {
      const {data:pending,error}=await adminClient.from('ticket_email_events')
        .select('ticket_id,actor_id,profiles!inner(role,staff_role,active),ticket_comments!inner(review_only,email_message_id,is_system)')
        .is('processed_at',null).eq('event_type','comment_added').eq('profiles.active',true)
        .eq('ticket_comments.is_system',false).eq('ticket_comments.review_only',false).is('ticket_comments.email_message_id',null)
        .or('role.eq.admin,staff_role.eq.reviewer',{referencedTable:'profiles'})
        .or('leased_until.is.null,leased_until.lt.'+new Date().toISOString())
        .gt('created_at',new Date(Date.now()-86400000).toISOString()).order('created_at').limit(1).maybeSingle();
      if(error)throw error;
      if(!pending)return res.status(200).json({sent:0});
      ticketId=pending.ticket_id;
      actorId=pending.actor_id;
    } else {
      const { data: { user }, error } = await adminClient.auth.getUser(authorization.replace(/^Bearer\s+/i, ''));
      if(error||!user)throw new Error('Invalid session');
      const publicKey=process.env.VITE_SUPABASE_PUBLISHABLE_KEY||process.env.SUPABASE_ANON_KEY;
      if(!publicKey)throw new Error('Workspace access check unavailable');
      const sessionClient=createClient(supabaseUrl,publicKey,{
        auth:{persistSession:false,autoRefreshToken:false},
        global:{headers:{Authorization:authorization,'User-Agent':String(req.headers['user-agent']||'')}},
      });
      const access=await sessionClient.rpc('workspace_access',{mobile:req.headers['sec-ch-ua-mobile']==='?1'});
      if(!['admin','client','team'].includes(access.data))return res.status(403).json({error:'Workspace access denied.'});
      actorId=user.id;
    }
    if (typeof ticketId !== 'string' || !/^[0-9a-f-]{36}$/i.test(ticketId)) throw new Error('A valid ticket ID is required');

    const [{ data: caller }, { data: ticket }] = await Promise.all([
      adminClient.from('profiles').select('id,email,full_name,role,staff_role,active').eq('id', actorId).single(),
      adminClient.from('tickets').select('id,ticket_number,subject,country,tax_year,status,priority,requester_id,requester_email,requester_name,assigned_to,reviewer_id').eq('id', ticketId).single(),
    ]);
    if (!caller || !caller.active || !ticket) throw new Error('Ticket or active profile not found');
    const isParticipant = (caller.role === 'admin' && ticket.assigned_to===caller.id) || (caller.role === 'client' && ticket.requester_id === caller.id) || (caller.staff_role === 'reviewer' && ticket.reviewer_id === caller.id) || (caller.staff_role === 'preparer' && ticket.assigned_to === caller.id);
    if (!isParticipant) throw new Error('You do not have access to this ticket');

    if (caller.staff_role === 'preparer') return res.status(200).json({ sent: 0 });

    const {data:account,error:accountError}=await adminClient.from('profiles')
      .select('id,email,full_name,role,staff_role,active').eq('id',ticket.requester_id).single();
    if(accountError)throw accountError;
    // Admin-created requests can predate client registration.
    const requester:Profile|null=account.role==='client' ? (account.active ? account : null)
      : account.role==='admin' && ticket.requester_email ? {...account,id:'manual',role:'client',email:ticket.requester_email,full_name:ticket.requester_name||'Client'} : null;
    const administrator:Profile={id:'support',email:support,role:'admin',staff_role:null,active:true,full_name:'Support'};
    const {data:claimed,error:claimError}=await adminClient.rpc('claim_support_mail',{target:ticketId,actor:caller.id});
    if(claimError)throw claimError;
    const events=(claimed as EmailEvent[]).sort((a,b)=>a.created_at.localeCompare(b.created_at));
    if (!events.length) return res.status(200).json({ message: 'No pending notifications', sent: 0 });

    const transporter = nodemailer.createTransport({ host: smtpHost, port: smtpPort, secure: smtpPort === 465, auth: { user: smtpUser, pass: smtpPass } });
    // Sequence counter: count already-sent events so each outgoing email gets a unique #NNN reference
    let seqBase = 1;
    {
      const { count: sentCount } = await adminClient.from('ticket_email_events')
        .select('id', { count: 'exact', head: true })
        .eq('ticket_id', ticketId).not('processed_at', 'is', null);
      seqBase = (sentCount ?? 0) + 1;
    }
    let sent = 0;
    let failed = 0;
    let failureDetail = '';
    let seqOffset = 0;
    for (const event of events) {
      seqOffset += 1;
      const seq = String(seqBase + seqOffset - 1).padStart(3, '0');
      const recipients = caller.role === 'client'
        ? [administrator]
        : requester ? [requester] : [];
      if (event.event_type === 'ticket_created') recipients.push(administrator);
      const uniqueRecipients = [...new Map(recipients
        .filter((p) => p.id !== caller.id || (event.event_type === 'ticket_created' && p.id === administrator.id))
        .map((p) => [p.email.toLowerCase(), p])).values()];
      let eventComplete = uniqueRecipients.length>0;
      if(!eventComplete){failed++;failureDetail='No active client address for this request.';}
      for (const recipient of uniqueRecipients) {
        const normalizedEmail = recipient.email.trim().toLowerCase();
        if(!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(normalizedEmail)){failed++;eventComplete=false;continue;}
        let existing: { id: string; sent_at: string | null; attempts: number } | null = null;
        {
          const { data, error: dlErr } = await adminClient.from('ticket_email_deliveries').select('id,sent_at,attempts').eq('event_id', event.id).eq('recipient_email', normalizedEmail).maybeSingle();
          if (dlErr) throw dlErr;
          existing = data;
        }
        if (existing?.sent_at) continue;
        const attempts = Number(existing?.attempts ?? 0) + 1;
        const delivery = renderEmail(ticket as Ticket, event, caller as Profile, recipient, portalUrl, seq);
        try {
          await transporter.sendMail({ from: `"Simplicon Tax Advisors" <${smtpFrom}>`, replyTo: ticketReplyTo, to: normalizedEmail, subject: delivery.subject, text: delivery.text, html: delivery.html });
          const {error:logError}=await adminClient.from('ticket_email_deliveries').upsert({ event_id: event.id, recipient_email: normalizedEmail, attempts, sent_at: new Date().toISOString(), last_error: null }, { onConflict: 'event_id,recipient_email' });
          if(logError)throw logError;
          sent += 1;
        } catch (sendError) {
          eventComplete = false;
          failed += 1;
          const smtpError = sendError as { code?: string; responseCode?: number; command?: string } | null;
          console.error('Ticket notification SMTP delivery failed', {
            code: smtpError?.code ?? 'unknown',
            responseCode: smtpError?.responseCode ?? 'unknown',
            command: smtpError?.command ?? 'unknown',
            message: sendError instanceof Error ? sendError.message : 'Unknown SMTP error',
          });
          failureDetail ||= smtpFailureDetail(sendError);
          await adminClient.from('ticket_email_deliveries').upsert({ event_id: event.id, recipient_email: normalizedEmail, attempts, last_error: sendError instanceof Error ? sendError.message.slice(0, 1000) : 'SMTP delivery failed' }, { onConflict: 'event_id,recipient_email' });        }
      }
      await adminClient.from('ticket_email_events').update({ attempts: event.attempts + 1, processed_at: eventComplete ? new Date().toISOString() : null, last_error: eventComplete ? null : 'One or more recipients could not be reached' }).eq('id', event.id);
    }
    if (failed) return res.status(502).json({ error: 'One or more notification emails could not be sent', detail: failureDetail, sent, failed });
    return res.status(200).json({ message: `${sent} notification email${sent === 1 ? '' : 's'} sent`, sent });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    const status = message === 'Missing authorization' || message === 'Invalid session' ? 401
      : message === 'A valid ticket ID is required' ? 400
      : message === 'You do not have access to this ticket' ? 403
      : message === 'Ticket or active profile not found' ? 404
      : message.includes('not configured') ? 503
      : 500;
    console.error('Ticket notification request failed:', message);
    return res.status(status).json({ error: status === 500 ? 'Notification service encountered an unexpected error' : message });
  }
}
