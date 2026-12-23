// Run with node --experimental-strip-types tests/document-pages.mjs
import {renderPage,previewHeaders} from '../server/document-pages.ts';
import {strict as assert} from 'node:assert';
import sharp from 'sharp';
import ExcelJS from 'exceljs';
import {zipSync,strToU8} from 'fflate';

export function demoPdf(){
  let pdf='%PDF-1.4\n';
  const offsets=[];
  function object(body){
    offsets.push(pdf.length);
    pdf+=offsets.length+' 0 obj\n'+body+'\nendobj\n';
  }
  object('<< /Type /Catalog /Pages 2 0 R >>');
  object('<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>');
  for(const n of [5,6])object('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents '+n+' 0 R >>');
  for(const line of ['Employment income     $55,000','Interest income     $250']){
    const stream='0.04 0.38 0.36 rg 40 690 532 60 re f BT /F1 20 Tf 1 1 1 rg 58 713 Td (Sample tax statement) Tj 0.08 0.19 0.25 rg 0 -84 Td ('+line+') Tj 0 -50 Td /F1 13 Tf (Fictional data for local review only) Tj ET\n';
    object('<< /Length '+stream.length+' >>\nstream\n'+stream+'endstream');
  }
  object('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const start=pdf.length;
  pdf+='xref\n0 8\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('');
  return Buffer.from(pdf+'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF');
}
export async function samples(){
  const book=new ExcelJS.Workbook();
  for(const [name,title,items] of [
    ['Income','2025   /   Income summary',[['Employment','W-2','Northstar Studio',55000],['Interest','1099-INT','Sample Bank',250],['Dividends','1099-DIV','Sample Brokerage',725]]],
    ['Expenses','2025   /   Business expenses',[['Supplies','Receipt','Office stationery',165],['Software','Invoice','Annual subscription',280]]]
  ]){
    const sheet=book.addWorksheet(name);
    sheet.columns=[25,18,32,22].map(width=>({width}));
    sheet.mergeCells('A1:D1');
    sheet.getCell('A1').value=title;
    sheet.addRow(['Category','Document','Description','Amount']);
    sheet.addRows(items);
    sheet.addRow(['Total',null,null,{formula:'SUM(D3:D'+(items.length+2)+')',result:items.reduce((sum,a)=>sum+a[3],0)}]);
    sheet.getColumn(4).numFmt='"$"#,##0.00';
    sheet.eachRow((row,n)=>{
      row.height=n===1?36:26;
      row.eachCell({includeEmpty:true},cell=>{
        cell.font={name:'Calibri',size:n===1?16:11,bold:n<=2||n===sheet.rowCount,color:{argb:n===1?'FFFFFFFF':'FF183952'}};
        cell.alignment={vertical:'middle',horizontal:cell.col===4?'right':'left',indent:1};
        const fill=n===1?'FF125F5A':n===2?'FFE4F1F0':n===sheet.rowCount?'FFD8E9F4':n%2?'FFFFFFFF':'FFF4F7F9';
        cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:fill}};
      });
    });
    sheet.getCell('A1').alignment={horizontal:'left',vertical:'middle',indent:1};
  }
  const doc=zipSync({
    '_rels/.rels':strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    '[Content_Types].xml':strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    'word/document.xml':strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:b/><w:color w:val="125F5A"/><w:sz w:val="42"/></w:rPr><w:t>Sample client notes</w:t></w:r></w:p><w:p><w:r><w:t>2025 tax year</w:t></w:r></w:p><w:p><w:r><w:t>Please review the income summary and business expenses in the attached workbook.</w:t></w:r></w:p></w:body></w:document>')
  });
  return new Map([
    ['Tax statement.pdf',demoPdf()],
    ['Income.xlsx',Buffer.from(await book.xlsx.writeBuffer())],
    ['Client notes.docx',Buffer.from(doc)],
    ['Records.zip',Buffer.from(zipSync({'client.txt':strToU8('Sample notes')}))],
    ['Notes.txt',Buffer.from('First line\n'.repeat(65))],
    ['Receipt.png',await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="650" height="380"><rect width="100%" height="100%" fill="white"/><text x="40" y="90" font-size="28">Sample receipt</text></svg>')).png().toBuffer()]
  ]);
}
if(process.argv[1]?.endsWith('document-pages.mjs')){
  for(const [name,data] of await samples()){
    const result=await renderPage(data,name,1);
    const {count,bytes}=result;
    if(name==='Income.xlsx'){
      const headers=previewHeaders(result);
      assert.deepEqual(JSON.parse(decodeURIComponent(headers['X-Worksheets'])),[{name:'Income',page:1},{name:'Expenses',page:2}]);
      assert.equal(headers['X-Preview-Scale'],'2');
      const fill=await sharp(bytes).extract({left:100,top:56,width:1,height:1}).removeAlpha().raw().toBuffer();
      assert.deepEqual([...fill],[18,95,90],'merged heading preserves its original teal background');
    }
    if(name==='Client notes.docx')assert.equal((await sharp(bytes).metadata()).width,2000);
    assert.equal((await sharp(bytes).metadata()).format,'webp');
    if(count>1)assert.notDeepEqual((await renderPage(data,name,2)).bytes,bytes);
    assert(count>=1);
    console.log(name,count,bytes.length);
  }
  const book=new ExcelJS.Workbook();
  const grid=book.addWorksheet('Sales €');
  grid.getCell('A1').value='Start';
  grid.getCell('AD110').value='End';
  grid.getRow(2).hidden=true;
  grid.getColumn(4).hidden=true;
  book.addWorksheet('Hidden',{state:'hidden'}).getCell('A1').value='Hidden';
  const data=Buffer.from(await book.xlsx.writeBuffer());
  const first=await renderPage(data,'Large.xlsx',1);
  assert.deepEqual(first.sheets,[{name:'Sales €',page:1}]);
  assert(first.count>=4,'expected horizontal and vertical pages, got '+first.count);
  assert.notDeepEqual((await renderPage(data,'Large.xlsx',first.count)).bytes,first.bytes);
  const csv=await renderPage(Buffer.from('First,Second\n123,456'),'Table.csv',1);
  const tsv=await renderPage(Buffer.from('First\tSecond\n123\t456'),'Table.tsv',1);
  assert.deepEqual(csv.bytes,tsv.bytes);
  await assert.rejects(renderPage(demoPdf(),'sample.pdf',3));
  await assert.rejects(renderPage(Buffer.from('bad file'),'broken.bin',1));
}
