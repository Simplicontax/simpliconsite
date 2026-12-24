// Run with node --experimental-strip-types tests/support-mail.mjs. No external requests.
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import notify from '../api/ticket-notification.ts';
import inbound from '../api/inbound-email.ts';
import contact from '../api/contact.ts';
import sync from '../api/sync-ticket-replies.ts';
import { ImapFlow } from 'imapflow';

const support='support@simplicontax.com';
const escalation='filings@simplicontax.com';
Object.assign(process.env,{SUPABASE_URL:'https://example.invalid',SUPABASE_SERVICE_ROLE_KEY:'test',SUPABASE_ANON_KEY:'sample',SUPPORT_SMTP_PASS:'test',SMTP_USER:'old@example.test',SMTP_FROM:'old@example.test',TICKET_REPLY_TO:'old@example.test',CLOUDMAILIN_TOKEN:'local-test'});
const ticket={id:'10000000-0000-4000-8000-000000000000',ticket_number:'ST-002000',subject:'Sample',country:'India',tax_year:2025,status:'open',priority:'Normal',requester_id:'client',assigned_to:'prep',reviewer_id:'review'};
const accounts=Object.fromEntries(['admin','prep','review','client'].map(id=>[id,{id,full_name:id,active:true,email:id+'@example.test',role:['review','prep'].includes(id)?'team':id,staff_role:({review:'reviewer',prep:'preparer'})[id]}]));
const sent=[],imported=[];
let actor,delivered=false;
nodemailer.createTransport=options=>({sendMail:async mail=>{
 assert.equal(options.auth.user,support);
 sent.push(mail);
}});
globalThis.fetch=async (input,init)=>{
 const url=new URL(input.url||input), path=url.pathname.split('/').pop();
 const result=(x,status=200)=>Response.json(x,{status});
 const field=k=>url.searchParams.get(k)?.slice(3);
 if(path==='workspace_access')return result(accounts[actor].role);
 if(path==='user')return result(accounts[actor]);
 if(path==='profiles'){
   if(field('email'))return result(Object.values(accounts).filter(p=>p.email===field('email')));
   return result(accounts[field('id')]);
 }
 if(path==='tickets')return result(field('ticket_number')?[ticket]:ticket);
 if(path==='claim_support_mail')return result([{id:actor,actor_id:actor,ticket_id:ticket.id,attempts:0,event_type:'comment_added',detail:'Test <reply>',created_at:new Date().toISOString()}]);
 if(path==='ticket_email_deliveries') {
   if(init.method==='POST')delivered=true;
   return result(delivered?[{sent_at:new Date().toISOString()}]:[]);
 }
 if(path==='ticket_email_events')return result([]);
 if(path==='ticket_comments'){
   const row=JSON.parse(init.body);
   if(imported.some(c=>c.id===row.id))return result({code:'23505'},409);
   imported.push(row);return result([]);
 }
 throw Error(path);
};
const request=async (handler,body)=>{
 const res={setHeader(){},status(code){this.code=code;return this},json(obj){this.body=obj;}};
 await handler({method:'POST',headers:{authorization:'Bearer demo'},query:{token:'local-test'},body},res);
 assert.equal(res.code,200,JSON.stringify(res.body));
 return res.body;
};
for(actor of ['admin','review','prep','client']){
 ticket.assigned_to=actor==='admin'?'admin':'prep';
 delivered=false;
 const before=sent.length;
 await request(notify,{ticketId:ticket.id});
 await request(notify,{ticketId:ticket.id});
 assert.equal(sent.length-before,actor==='prep'?0:1);
 if(actor==='prep')continue;
 const mail=sent.at(-1);
 assert.ok(mail.from.includes(support));
 assert.equal(mail.replyTo,support);
 assert.equal(mail.to,actor==='client'?support:accounts.client.email);
 assert.ok(mail.html.includes('Test &lt;reply&gt;'));
 assert.equal(mail.cc,undefined);
 assert.equal(mail.bcc,undefined);
 assert.ok(!mail.subject.includes(escalation));
 for(const body of [mail.text,mail.html]){
   assert.equal(body.includes(escalation),actor!=='client');
   if(actor!=='client')assert.ok(body.includes('reply to this email and add '+escalation+' to Cc.'));
 }
}
const reply={headers:{subject:'Re: '+sent[0].subject,from:accounts.client.email,to:support,cc:escalation,'message-id':'<example@test>'},plain:'Confirmed.\nOn Monday, Support wrote:\n> Old text'};
assert.equal((await request(inbound,reply)).message,'imported');
assert.equal((await request(inbound,reply)).message,'duplicate');
assert.equal(imported[0].body,'Confirmed.');
assert.equal(imported[0].ticket_id,ticket.id);
assert.equal(imported[0].author_id,ticket.requester_id);
for(const changes of [{from:'unknown@example.test'},{to:'old@example.test'},{from:accounts.review.email}]){
 const headers={...reply.headers,...changes,'message-id':'<new@test>'};
 await request(inbound,{headers,plain:'Ignored'});
}
assert.equal(imported.length,1);
Object.assign(process.env,{CONTACT_TO:'old@example.test',CRON_SECRET:'demo',IMAP_USER:'old@example.test'});
const form=()=>contact.fetch(new Request('https://example.invalid/api/contact',{
 method:'POST',headers:{'content-type':'application/json'},
 body:JSON.stringify({name:'Sample',email:'visitor@example.test',subject:'Callback',message:'Please call me.',to:'extra@example.test'})
}));
const before=sent.length;
assert.equal((await form()).status,200);
assert.equal(sent.length,before+1);
const enquiry=sent.at(-1);
assert.equal(enquiry.to,support);
assert.equal(enquiry.replyTo,'visitor@example.test');
assert.equal(enquiry.cc,undefined);
assert.equal(enquiry.bcc,undefined);
assert.ok(!JSON.stringify(enquiry).includes(escalation));
process.env.TICKET_REPLY_IMAP_FOLDER='Ticket Replies';
let searched=false;
Object.assign(ImapFlow.prototype,{
 async connect(){assert.equal(this.options.auth.user,support)},
 async list(){return [{path:'INBOX'}]},
 async getMailboxLock(path){assert.equal(path,'INBOX');return {release(){}}},
 async search(query){
   assert.deepEqual(query,{seen:false,subject:'ST-',to:support,not:{from:support}});
   searched=true;
   return [];
 },
 async logout(){}
});
await request(sync,{});
assert.ok(searched);
console.log('PASS ticket recipients, escalation copy, website forms and support reply routing');
