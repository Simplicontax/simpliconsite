import {createClient} from '@supabase/supabase-js';

function reply(status:number,error?:string){
  return Response.json(error?{error}:{ok:true},{status,headers:{'Cache-Control':'no-store'}});
}

export default {
  async fetch(request:Request):Promise<Response>{
    if(request.method!=='POST')return reply(405,'Use POST.');
    const auth=request.headers.get('authorization');
    if(!auth?.match(/^Bearer \S+$/i))return reply(401,'Please sign in again.');
    const url=process.env.SUPABASE_URL||process.env.VITE_SUPABASE_URL;
    const publicKey=process.env.VITE_SUPABASE_PUBLISHABLE_KEY||process.env.SUPABASE_ANON_KEY;
    const serviceKey=process.env.SUPABASE_SERVICE_ROLE_KEY;
    if(!url||!publicKey||!serviceKey)return reply(503,'Profile service unavailable.');
    const values=await request.json().catch(()=>null);
    if(!values||!['id','originalEmail','email','fullName','phone','jobTitle'].every(key=>typeof values[key]==='string')
      ||!/^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(values.id)){
      return reply(400,'Check the profile details.');
    }
    const options={auth:{persistSession:false,autoRefreshToken:false}};
    try{
      // Run the role check and stage any sign-in change under the caller's own JWT.
      const caller=createClient(url,publicKey,{...options,global:{headers:{Authorization:auth}}});
      const email=values.email.trim().toLowerCase();
      const {data:editId,error}=await caller.rpc('edit_user_profile',{
        member:values.id,original_email:values.originalEmail,new_email:email,
        new_name:values.fullName,new_phone:values.phone,new_title:values.jobTitle,
      });
      if(error){
        if(error.code==='42501')return reply(403,'Only administrators can edit profiles.');
        return reply(400,error.code==='P0001'?error.message:'Unable to update this profile.');
      }
      if(!editId)return reply(200);

      const admin=createClient(url,serviceKey,options);
      try{
        const result=await admin.auth.admin.updateUserById(values.id,{email,email_confirm:true});
        if(result.error||result.data.user?.email?.toLowerCase()!==email){
          return reply(409,'Couldn’t update the sign-in address. Check that it’s valid and available.');
        }
        return reply(200);
      }finally{
        // Successful changes consume this record in the Auth transaction.
        await admin.from('pending_profile_edits').delete().eq('edit_id',editId);
      }
    }catch{
      return reply(503,'Couldn’t confirm the update. Refresh Users before trying again.');
    }
  },
};
