import { Worker } from 'node:worker_threads';
import sharp from 'sharp';
import { fromBuffer, type Entry } from 'yauzl';

const MB=1024*1024;
function check(valid:unknown): asserts valid {
  if(!valid)throw new Error('Unsupported preview');
}

async function archive(data:Buffer) {
  return new Promise<string[]>((resolve,reject)=>{
    fromBuffer(data,{lazyEntries:true},(err,zip)=>{
      if(err||!zip)return reject(err);
      const names:string[]=[];
      let size=0;
      zip.on('error',reject).on('end',()=>resolve(names)).on('entry',(entry:Entry)=>{
        size+=entry.uncompressedSize;
        if(entry.isEncrypted()||size>80*MB||names.length>=4000||entry.fileName.length>1024){
          zip.close();
          return reject(new Error('Archive limit'));
        }
        names.push(entry.fileName);
        zip.readEntry();
      });
      zip.readEntry();
    });
  });
}

async function textPage(text:string,page:number) {
  check(text.trim()&&text.length<=8*MB);
  const lines:string[]=[];
  for(const row of text.replace(/\r\n?/g,'\n').replace(/\t/g,'    ').split('\n')){
    for(let i=0;i<Math.max(1,row.length);i+=98)lines.push(row.slice(i,i+98));
    check(lines.length<=150000);
  }
  const count=Math.ceil(lines.length/54);
  check(page<=count);
  const body=lines.slice((page-1)*54,page*54).map((line,i)=>{
    const safe=line.replace(/[\x00-\x1f]/g,' ').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
    return '<text x="52" y="'+(70+i*32)+'">'+safe+'</text>';
  }).join('');
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="1500" height="1840"><rect width="100%" height="100%" fill="white"/><g xml:space="preserve" fill="#143348" font-family="monospace" font-size="22">'+body+'</g></svg>';
  return {count,bytes:await sharp(Buffer.from(svg)).webp({quality:92}).toBuffer()};
}

type PreviewPage={bytes:Buffer;count:number;sheets?:{name:string;page:number}[]};
export function previewHeaders(result:PreviewPage){
  const headers:Record<string,string>={'Content-Type':'image/webp','X-Page-Count':String(result.count)};
  if(result.sheets){
    const encoded=encodeURIComponent(JSON.stringify(result.sheets));
    if(encoded.length<=6000)headers['X-Worksheets']=encoded;
    headers['X-Preview-Scale']='2';
  }
  return headers;
}

// One conversion at a time per process. Reuse the engine briefly for page turns,
// and retire a failed or unresponsive worker before taking another request.
let engine:Worker|undefined;
let idle:NodeJS.Timeout|undefined;
let available=Promise.resolve();
function retire(){
  clearTimeout(idle);
  void engine?.terminate();
  engine=undefined;
}

function officePage(data:Buffer,ext:string,page:number){
  const job=available.then(async ()=>{
    clearTimeout(idle);
    const worker=engine??=new Worker(new URL('./office-worker.mjs',import.meta.url));
    worker.removeListener('error',retire);
    worker.ref();
    let timer:NodeJS.Timeout|undefined;
    try{
      const result=await new Promise<PreviewPage|{pdf:Uint8Array}>((resolve,reject)=>{
        const fail=()=>reject(new Error('Office rendering failed'));
        timer=setTimeout(fail,40000);
        worker.once('error',fail).once('exit',fail).once('message',value=>value?resolve(value):fail());
        worker.postMessage({data,ext,page});
      });
      if('pdf' in result)return await renderPage(Buffer.from(result.pdf),'preview.pdf',page);
      return {...result,bytes:Buffer.from(result.bytes)};
    }catch(error){
      retire();
      throw error;
    }finally{
      clearTimeout(timer);
      worker.removeAllListeners('message').removeAllListeners('error').removeAllListeners('exit');
      if(engine){
        worker.once('error',retire);
        idle=setTimeout(retire,30000);
        idle.unref();
        worker.unref();
      }
    }
  });
  available=job.then(()=>{},()=>{});
  return job;
}

export async function renderPage(data:Buffer,name:string,page:number):Promise<PreviewPage>{
  check(Number.isSafeInteger(page)&&page>=1&&data.length<=50*MB);
  const ext=name.split('.').pop()?.toLowerCase()||'';
  if(ext==='pdf'||data.subarray(0,5).toString()==='%PDF-'){
    const {PDFiumLibrary}=await import('@hyzyla/pdfium/inline');
    const library=await PDFiumLibrary.init({disableBase64Warning:true});
    try {
      const doc=await library.loadDocument(data);
      try {
        const count=doc.getPageCount();
        check(page<=count);
        const sheet=doc.getPage(page-1);
        const {originalWidth:w,originalHeight:h}=sheet.getOriginalSize();
        check(w>0&&h>0&&Number.isFinite(w+h));
        const image=await sheet.render({scale:Math.min(2000/w,2600/h,4),renderFormFields:true,
          render:async ({width,height,data})=>sharp(data,{raw:{width,height,channels:4}}).webp({quality:90}).toBuffer()});
        return {count,bytes:Buffer.from(image.data)};
      }finally{doc.destroy();}
    }finally{library.destroy();}
  }
  if(data[0]===80&&data[1]===75){
    const entries=await archive(data);
    if(ext==='zip')return textPage('Archive contents\n\n'+entries.join('\n'),page);
  }
  if(['xlsx','xls','xlsb','xlsm','ods','csv','tsv','doc','docx','ppt','pptx','odt','odp','odg','rtf'].includes(ext)){
    return officePage(data,ext,page);
  }
  if(ext==='epub'){
    const {OfficeParser}=await import('officeparser');
    const ast=await OfficeParser.parseOffice(data,{extractAttachments:false,ocr:false});
    return textPage(String((await ast.to('text')).value),page);
  }
  if(['txt','json','xml','md','log','tex','eml','qif','ofx','qfx','iif'].includes(ext)){
    check(data.length<=8*MB);
    return textPage(data.toString('utf8'),page);
  }
  // Only re-encoded pixels leave the renderer. Never embed an uploaded URL or HTML.
  const options={limitInputPixels:50000000};
  const info=await sharp(data,options).metadata();
  check(['jpeg','png','webp','gif','tiff','heif','avif','jp2'].includes(info.format||''));
  const count=info.pages||1;
  check(page<=count);
  const bytes=await sharp(data,{...options,page:page-1}).rotate()
    .resize(2000,2600,{fit:'inside',withoutEnlargement:true}).flatten({background:'white'}).webp({quality:88}).toBuffer();
  return {count,bytes};
}
