import type { SupabaseClient } from '@supabase/supabase-js';

const dialog = document.getElementById('fileViewer') as HTMLDialogElement;
const canvas = dialog.querySelector('canvas')!;
const surface = document.getElementById('viewerSurface')!;
const status = document.getElementById('viewerStatus')!;
const position = document.getElementById('viewerPosition')!;
const title = document.getElementById('viewerName')!;
const button = (name:string) => document.getElementById('viewer'+name) as HTMLButtonElement;
const worksheets=document.getElementById('viewerSheets')!;
let pending:AbortController | undefined;
let observer:ResizeObserver|undefined;

function clearPage(){
  observer?.disconnect();
  observer=undefined;
  worksheets.replaceChildren();
  worksheets.hidden=true;
  pending?.abort();
  pending=undefined;
  canvas.width=canvas.height=0;
  canvas.hidden=true;
  title.textContent=position.textContent=status.textContent='';
}
export function closePreview(){
  if(dialog.open)dialog.close();
  clearPage();
}
dialog.addEventListener('close',()=>{if(!dialog.open)clearPage();});
button('Close').onclick=closePreview;
surface.oncontextmenu=e=>e.preventDefault();
dialog.onkeydown=e=>{
  if((e.ctrlKey||e.metaKey)&&['s','p'].includes(e.key.toLowerCase()))e.preventDefault();
  if(e.key==='ArrowRight')button('Next').click();
  if(e.key==='ArrowLeft')button('Prev').click();
};

export async function previewDocument(client:SupabaseClient,id:string,name:string){
  clearPage();
  title.textContent=name;
  if(!dialog.open)dialog.showModal();
  let page=1, pages=1, zoom=1, density=1;
  function resize(value=zoom){
    zoom=Math.min(5,Math.max(.5,value));
    button('Less').disabled=canvas.hidden||zoom<=.5;
    button('More').disabled=canvas.hidden||zoom>=5;
    button('Fit').disabled=canvas.hidden;
    if(canvas.hidden)return;
    // Measure the padded viewport independently of any scrollbars from manual zoom.
    const style=getComputedStyle(surface);
    const bounds=surface.getBoundingClientRect();
    const width=Math.floor(bounds.width-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight));
    const height=Math.floor(bounds.height-parseFloat(style.paddingTop)-parseFloat(style.paddingBottom));
    const fit=Math.min(1/density,width/canvas.width,height/canvas.height);
    canvas.style.width=Math.max(1,Math.floor(canvas.width*fit*zoom))+'px';
    canvas.style.height=Math.max(1,Math.floor(canvas.height*fit*zoom))+'px';
    if(zoom<=1)surface.scrollTo(0,0);
  }
  observer=new ResizeObserver(()=>resize());
  observer.observe(surface);

  function updateSheets(header:string|null){
    if(!header)return;
    const sheets:{name:string;page:number}[]=JSON.parse(decodeURIComponent(header));
    if(!worksheets.childElementCount){
      for(const sheet of sheets){
        const tab=document.createElement('button');
        tab.type='button';
        tab.textContent=sheet.name;
        tab.onclick=()=>void show(sheet.page);
        worksheets.append(tab);
      }
    }
    worksheets.hidden=false;
    sheets.forEach((sheet,i)=>{
      const active=sheet.page<=page&&(!sheets[i+1]||sheets[i+1].page>page);
      const tab=worksheets.children[i];
      tab.setAttribute('aria-pressed',String(active));
      if(active)tab.scrollIntoView({block:'nearest',inline:'nearest'});
    });
  }
  async function show(n:number){
    pending?.abort();
    const request=new AbortController();
    pending=request;
    const {signal}=request;
    canvas.hidden=true;
    resize();
    button('Prev').disabled=button('Next').disabled=true;
    position.textContent='';
    status.textContent='Preparing preview…';
    try {
      const {data}=await client.auth.getSession();
      if(!data.session||signal.aborted)throw new Error();
      const response=await fetch('/api/document-preview?'+new URLSearchParams({id,page:String(n)}),{
        headers:{Authorization:'Bearer '+data.session.access_token},cache:'no-store',signal,
      });
      if(!response.ok||!response.headers.get('content-type')?.startsWith('image/'))throw new Error();
      const bitmap=await createImageBitmap(await response.blob());
      try {
        if(signal.aborted)return;
        canvas.width=bitmap.width;
        canvas.height=bitmap.height;
        canvas.getContext('2d')!.drawImage(bitmap,0,0);
      }finally{bitmap.close();}
      page=n;
      pages=Number(response.headers.get('X-Page-Count'))||1;
      position.textContent=page+' / '+pages;
      button('Prev').disabled=page===1;
      button('Next').disabled=page>=pages;
      status.textContent='';
      density=Number(response.headers.get('X-Preview-Scale'))||1;
      updateSheets(response.headers.get('X-Worksheets'));
      canvas.hidden=false;
      resize();
      surface.scrollTo(0,0);
    }catch{
      if(signal.aborted)return;
      status.textContent='This page is unavailable. Check your access or ask the uploader for an unlocked PDF.';
      button('Prev').disabled=n<=1;
      button('Next').disabled=n>=pages;
      page=n;
    }
  }
  button('Prev').onclick=()=>void show(page-1);
  button('Next').onclick=()=>void show(page+1);
  button('Less').onclick=()=>resize(zoom-.25);
  button('More').onclick=()=>resize(zoom+.25);
  button('Fit').onclick=()=>resize(1);
  resize(1);
  await show(1);
}
