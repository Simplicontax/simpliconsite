import {read,utils,writeFile} from '@e965/xlsx';

const headers=['Full name','Phone','Email','Source','Notes'];
export function downloadTemplate(){
  const sheet=utils.aoa_to_sheet([headers]);
  sheet['!cols']=[26,22,35,23,55].map(wch=>({wch}));
  const book=utils.book_new();
  utils.book_append_sheet(book,sheet,'Leads');
  writeFile(book,'Simplicon-leads.xlsx');
}

export function parseLeads(data:ArrayBuffer){
  if(data.byteLength>3*1024*1024)throw Error('Choose a workbook under 3 MB.');
  const book=read(data,{type:'array',sheets:0,sheetRows:1002});
  const sheet=book.Sheets[book.SheetNames[0]];
  if(!sheet?.['!ref'])throw Error('The first sheet is empty.');
  const bounds=utils.decode_range(sheet['!ref']);
  if(bounds.e.r>1000 || bounds.e.c>25)throw Error('Use the template and upload up to 1,000 leads at a time.');
  const rows=utils.sheet_to_json<unknown[]>(sheet,{header:1,blankrows:true,defval:'',range:0});
  const names=rows.shift()?.map(x=>String(x).trim().toLowerCase())??[];
  const indices=headers.map(h=>names.indexOf(h.toLowerCase()));
  if(indices[0]<0||indices[1]<0||names.some((n,i)=>n&&(!indices.includes(i)||i!==names.indexOf(n))))
    throw Error('Use the Excel template with Full name and Phone in the first row.');
  const result=[],seen=new Set<string>();
  let skipped=0;
  for(const [idx,cells] of rows.entries()){
    const fail=(msg:string)=>Error(`Row ${idx+2} — ${msg}`);
    if(indices.some(c=>c>=0&&sheet[utils.encode_cell({r:idx+1,c})]?.f))throw fail('Paste values instead of formulas.');
    const [full_name,raw,email,source,notes]=indices.map(c=>String(cells[c]??'').trim());
    if(![full_name,raw,email,source,notes].some(Boolean))continue;
    if(!full_name||full_name.length>120)throw fail('Enter a name up to 120 characters.');
    const phone='+'+raw.replace(/^\+/,'').replace(/[\s().-]/g,'');
    if(!/^\+[1-9]\d{6,14}$/.test(phone))throw fail('Include the country code and phone number, e.g. +12025550123.');
    if(email&&(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))throw fail('Check the email address.');
    if(source.length>80||notes.length>1000)throw fail('Use up to 80 characters for Source and 1,000 for Notes.');
    if(seen.has(phone)){skipped++;continue;}
    seen.add(phone);
    result.push({full_name,phone,email,source,notes});
  }
  if(!result.length)throw Error('Add at least one lead below the header.');
  return {rows:result,skipped};
}
