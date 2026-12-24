// Exercise the Node routes with a fake Supabase transport. No remote calls.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import profiles from '../api/update-profile.ts';
import bank from '../api/tax-filing-bank.ts';

process.env.SUPABASE_URL='https://example.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY='local-service';
process.env.VITE_SUPABASE_PUBLISHABLE_KEY='local-public';
const id='00000000-0000-4000-8000-000000000002';
const body={id,fullName:'Sample User',email:'sample@example.test',originalEmail:'old@example.test',phone:'',jobTitle:'Manager'};
const headers={Authorization:'Bearer sample','Content-Type':'application/json'};
const update=()=>profiles.fetch(new Request('https://example.invalid/api/update-profile',{method:'POST',headers,body:JSON.stringify(body)}));
let mode='denied',access='desktop_required',staffRole='';
const calls=[];
let bankRecord={bank_method:'later'};
globalThis.fetch=async(input,init)=>{
  const path=new URL(input.url||input).pathname;
  calls.push(path);
  if(path.endsWith('/rpc/edit_user_profile')){
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer sample');
    assert.equal(JSON.parse(init.body).member,id);
    if(mode==='denied')return Response.json({code:'42501',message:'Denied'},{status:403});
    return Response.json(mode==='name'?null:'pending-id');
  }
  if(path.endsWith('/admin/users/'+id)){
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer local-service');
    const data=JSON.parse(init.body);
    assert.equal(data.email,body.email);
    assert.equal(data.email_confirm,true);
    if(mode==='duplicate')return Response.json({message:'Duplicate'},{status:422});
    return Response.json({id,email:body.email});
  }
  if(path.endsWith('/pending_profile_edits')){
    assert.equal(init.method,'DELETE');
    return new Response(null,{status:204});
  }
  if(path.endsWith('/auth/v1/user'))return Response.json({id,email:body.email});
  if(path.endsWith('/rpc/workspace_access')){
    if(access==='desktop_required')assert.equal(new Headers(init.headers).get('user-agent'),'Android');
    return Response.json(access);
  }
  if(path.endsWith('/rpc/my_staff_role'))return Response.json(staffRole);
  if(path.endsWith('/rpc/save_tax_filing_bank')){
    const payload=JSON.parse(init.body);
    bankRecord={client_id:payload.p_client_id,bank_method:payload.p_method,encrypted_details:payload.p_encrypted_details};
    return Response.json(null);
  }
  if(path.endsWith('/rpc/read_tax_filing_bank'))return Response.json(bankRecord);
  throw Error('Unexpected request '+path);
};
for(const [name,status,expected] of [['denied',403,1],['name',200,1],['email',200,3],['duplicate',409,3]]){
  mode=name;
  calls.length=0;
  assert.equal((await update()).status,status);
  assert.equal(calls.length,expected);
}
calls.length=0;
const response=await bank.fetch(new Request('https://example.invalid/api/tax-filing-bank?ticket='+id,{headers:{...headers,'User-Agent':'Android'}}));
assert.equal(response.status,403);
assert.deepEqual(calls,['/auth/v1/user','/rest/v1/rpc/workspace_access']);
for(const state of ['approval_required','rejected','revoked']){
  calls.length=0;
  access=state;
  staffRole='reviewer';
  const result=await bank.fetch(new Request('https://example.invalid/api/tax-filing-bank?ticket='+id,{headers}));
  assert.equal(result.status,403);
  assert.deepEqual(calls,['/auth/v1/user','/rest/v1/rpc/workspace_access']);
}
for(const role of ['client','preparer','assistant','reviewer','admin']){
  calls.length=0;
  access=['admin','client'].includes(role)?role:'team';
  staffRole=role;
  const allowed=role==='reviewer'||role==='admin';
  const result=await bank.fetch(new Request('https://example.invalid/api/tax-filing-bank?ticket='+id,{headers}));
  // An authorized ticket with bank details deferred returns 404. Other roles never reach bank storage.
  assert.equal(result.status,allowed?404:403,role);
  assert.equal(calls.includes('/rest/v1/rpc/read_tax_filing_bank'),allowed,role);
}
process.env.TAX_FILING_BANK_ENCRYPTION_KEY=randomBytes(32).toString('base64');
access='client';
const details={bankName:'Example Bank',accountType:'checking',routingNumber:'100000007',accountNumber:'TEST-012'};
const post=await bank.fetch(new Request('https://example.invalid/api/tax-filing-bank',{
  method:'POST',headers,body:JSON.stringify({clientId:id,method:'direct_deposit',...details}),
}));
assert.equal(post.status,200);
assert(!bankRecord.encrypted_details.includes(details.accountNumber));
for(const role of ['admin','reviewer','preparer']){
  access=role==='admin'?'admin':'team';
  staffRole=role;
  const read=await bank.fetch(new Request('https://example.invalid/api/tax-filing-bank?ticket='+id,{headers}));
  if(role==='preparer')assert.equal(read.status,403);
  else assert.deepEqual(await read.json(),details);
}
console.log('PASS profile endpoint, mobile restriction, bank roles and client entry');
