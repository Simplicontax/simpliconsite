import { createClient } from '@supabase/supabase-js';
import { renderPage,previewHeaders } from '../server/document-pages.js';

const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'};
const fail=(status:number)=>new Response(null,{status,headers});

export default {
  async fetch(request:Request):Promise<Response>{
    if(request.method!=='GET')return fail(405);
    const auth=request.headers.get('authorization');
    const token=auth?.match(/^Bearer (\S+)$/i)?.[1];
    if(!auth||!token)return fail(401);
    const query=new URL(request.url).searchParams;
    const id=query.get('id');
    const page=Number(query.get('page')||1);
    if(!id||!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)||!Number.isSafeInteger(page)||page<1)return fail(400);
    const url=process.env.SUPABASE_URL||process.env.VITE_SUPABASE_URL;
    const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
    const publicKey=process.env.VITE_SUPABASE_PUBLISHABLE_KEY||process.env.SUPABASE_ANON_KEY;
    if(!url||!key||!publicKey)return fail(503);
    const options={auth:{persistSession:false,autoRefreshToken:false}};
    try {
      // Authenticate and authorize using the caller's RLS, including private review files.
      const caller=createClient(url,publicKey,{...options,global:{headers:{
        Authorization:auth,'User-Agent':request.headers.get('user-agent')||'',
        'Sec-CH-UA-Mobile':request.headers.get('sec-ch-ua-mobile')||'',
      }}});
      const {data:{user},error}=await caller.auth.getUser(token);
      if(error||!user)return fail(401);
      const {data:profile}=await caller.from('profiles').select('role,staff_role,active,removed_at').eq('id',user.id).single();
      if(!profile?.active||profile.removed_at||profile.role!=='team'||!['preparer','reviewer'].includes(profile.staff_role))return fail(403);
      const {data:allowed}=await caller.from('ticket_documents').select('id,ticket_id').eq('id',id).single();
      if(!allowed)return fail(404);
      const service=createClient(url,key,options);
      const {data:doc}=await service.from('ticket_documents').select('ticket_id,storage_path,file_name').eq('id',id).eq('ticket_id',allowed.ticket_id).single();
      if(!doc||!doc.storage_path.startsWith(doc.ticket_id+'/')||doc.storage_path.split('/').length!==2)return fail(404);
      const {data:file}=await service.storage.from('ticket-documents').download(doc.storage_path);
      if(!file)return fail(404);
      if(file.size>50*1024*1024)return fail(413);
      const result=await renderPage(Buffer.from(await file.arrayBuffer()),doc.file_name,page);
      if(result.bytes.length>4*1024*1024)return fail(413);
      return new Response(new Uint8Array(result.bytes),{headers:{...headers,...previewHeaders(result)}});
    }catch{return fail(422);}
  },
};
