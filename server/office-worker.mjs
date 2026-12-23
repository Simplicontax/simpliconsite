// Keep the WASM runtime and its filesystem off the request thread.
import { parentPort } from 'node:worker_threads';
import { createConverter } from '@matbee/libreoffice-converter/server';
import wasmLoader from '@matbee/libreoffice-converter/wasm/loader';
import sharp from 'sharp';

const converter=await createConverter({wasmLoader});
const lok=converter.getLokBindings();
const fs=converter.getModule().FS;

// Calc reports runs of "size in twips:last index". One CSS pixel is 15 twips.
// Break large sheets between cells and repeat the row and column headings.
function bands(axis,last,limit){
  const runs=key=>axis[key].trim().split(/\s+/).map(pair=>pair.split(':').map(Number));
  // Boolean runs omit the alternating value after the first range.
  const flags=key=>{
    const entries=runs(key);
    const initial=entries[0][0];
    return entries.map(([value,end],i)=>[initial^(i%2),end??value]);
  };
  const sizes=runs('sizes'), hidden=flags('hidden'), filtered=flags('filtered');
  const chunks=[];
  let s=0,h=0,f=0,offset=0,chunk={start:0,length:0,cells:[]};
  for(let i=0;i<=last;i++){
    while(sizes[s][1]<i)s++;
    while(hidden[h][1]<i)h++;
    while(filtered[f][1]<i)f++;
    const size=sizes[s][0];
    if(hidden[h][0]||filtered[f][0]||!size)continue;
    if(chunk.length && chunk.length+size>limit*15){
      chunks.push(chunk);
      chunk={start:offset,length:0,cells:[]};
    }
    chunk.cells.push({index:i,start:chunk.length,size});
    offset+=size;
    chunk.length+=size;
  }
  if(chunk.length)chunks.push(chunk);
  if(!chunks.length)throw new Error('No visible cells');
  return chunks;
}

function columnLabel(index){
  let label='';
  for(let n=index+1;n>0;n=Math.floor((n-1)/26))label=String.fromCharCode(65+(n-1)%26)+label;
  return label;
}

function headings(x,y,width,height){
  let labels='';
  for(const [axis,horizontal] of [[x,true],[y,false]]){
    const ratio=(horizontal?width:height)/axis.length;
    for(const cell of axis.cells){
      const center=(cell.start+cell.size/2)*ratio;
      const end=Math.round((cell.start+cell.size)*ratio);
      labels+=horizontal
        ? '<path d="M'+(90+end)+' 0v48" stroke="#bdcaca"/>'
        : '<path d="M0 '+(48+end)+'h90" stroke="#bdcaca"/>';
      if(cell.size*ratio<24)continue;
      labels+='<text x="'+(horizontal?90+center:45)+'" y="'+(horizontal?32:56+center)+'">'+
        (horizontal?columnLabel(cell.index):cell.index+1)+'</text>';
    }
  }
  return Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="'+(width+90)+'" height="'+(height+48)+'">'+
    '<rect width="100%" height="100%" fill="#edf2f2"/><path d="M90 0v48H0" fill="none" stroke="#bdcaca"/>'+
    '<g text-anchor="middle" font-family="sans-serif" font-size="22" fill="#425864">'+labels+'</g></svg>');
}

async function spreadsheet(doc,page){
  lok.documentInitializeForRendering(doc);
  const parts=lok.documentGetParts(doc);
  if(parts>256)throw new Error('Too many worksheets');
  const sheets=[];
  let count=0, selected;
  for(let part=0;part<parts;part++){
    if(JSON.parse(lok.getPartInfo(doc,part)||'{}').visible==='0')continue;
    lok.documentSetPart(doc,part);
    const {col,row}=lok.getDataArea(doc,part);
    if(col>16383||row>200000)throw new Error('Worksheet exceeds preview limit');
    const geometry=JSON.parse(lok.getCommandValues(doc,'.uno:SheetGeometryData?columns=1&rows=1&sizes=1&hidden=1&filtered=1'));
    const columns=bands(geometry.columns,Math.max(4,col),1200);
    const rows=bands(geometry.rows,Math.max(11,row),900);
    const index=page-count-1;
    sheets.push({name:lok.getPartName(doc,part)||'Sheet '+(part+1),page:count+1});
    count+=columns.length*rows.length;
    if(index>=0&&page<=count)selected={part,x:columns[index%columns.length],y:rows[Math.floor(index/columns.length)]};
  }
  if(!selected)throw new Error('Page unavailable');
  const {part,x,y}=selected;
  lok.documentSetPart(doc,part);
  const scale=Math.min(2/15,3000/x.length,3000/y.length);
  const width=Math.max(1,Math.round(x.length*scale)),height=Math.max(1,Math.round(y.length*scale));
  const pixels=lok.documentPaintTile(doc,width,height,x.start,y.start,x.length,y.length);
  if(lok.documentGetTileMode(doc)===1){
    // LibreOfficeKit may return BGRA on this platform.
    for(let i=0;i<pixels.length;i+=4){
      const blue=pixels[i];pixels[i]=pixels[i+2];pixels[i+2]=blue;
    }
  }
  const bytes=await sharp(headings(x,y,width,height))
    .composite([{input:Buffer.from(pixels),raw:{width,height,channels:4},left:90,top:48}])
    .webp({lossless:true}).toBuffer();
  return {bytes,count,sheets};
}

async function preview(data,ext,page){
  if(!['xlsx','xls','xlsb','xlsm','ods','csv','tsv'].includes(ext)){
    const pdf=await converter.convert(data,{inputFormat:ext,outputFormat:'pdf'});
    return {pdf:pdf.data};
  }
  if(ext==='csv'||ext==='tsv'){
    // Specify the delimiter to avoid Calc treating commas as thousands separators.
    const {read,write}=await import('@e965/xlsx');
    const book=read(new TextDecoder().decode(data),{type:'string',FS:ext==='csv'?',':'\t',raw:true,cellFormula:false});
    data=write(book,{type:'buffer',bookType:'xlsx'});
    ext='xlsx';
  }
  const path='/tmp/preview.'+ext;
  fs.writeFile(path,data);
  let doc;
  try{
    doc=lok.documentLoad(path);
    if(!doc||lok.documentGetDocumentType(doc)!==1)throw new Error('Invalid workbook');
    return await spreadsheet(doc,page);
  }finally{
    if(doc)lok.documentDestroy(doc);
    fs.unlink(path);
  }
}

parentPort.on('message',async ({data,ext,page})=>{
  try{parentPort.postMessage(await preview(data,ext,page));}
  catch{parentPort.postMessage(null);}
});
