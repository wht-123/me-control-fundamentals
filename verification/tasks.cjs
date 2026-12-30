// Run after verify.cjs. Input is the pinned course directory.
const fs=require('node:fs'),path=require('node:path'), assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright-core');
const file=path.resolve(process.argv[2]||'.','index.html'),source=fs.readFileSync(file,'utf8');
const url=pathToFileURL(file).href;
const lessons=Array.from(source.matchAll(/\['(c\d-s\d+)','([^']*)',(\d),'([^']+)'/g),m=>m.slice(1));
assert.equal(lessons.length,22);
const save=(name,rows)=>fs.writeFileSync(path.join(__dirname,name+'.csv'),rows.map(row=>row.map(x=>'"'+String(x).replaceAll('"','""')+'"').join(',')).join('\n')+'\n');
(async()=>{
 const b=await chromium.launch({channel:'msedge',headless:true});
 try{
 const page=await b.newPage({offline:true});
 page.setDefaultTimeout(4500);
 await page.goto(url+'#/graph');
 await page.waitForSelector('#kg .nd');
 const nodes=await page.evaluate(()=>KG.nodes.map(n=>n.id));
 const map=fs.readFileSync(path.join(__dirname,'mapping.csv'),'utf8').trim().split(/\r?\n/).slice(1).map(row=>row.replaceAll('"','').split(','));
 const rows=[['node','section','case','question','quiz_items','observed_section']];
 for(const node of nodes){
  const rec=lessons.find(l=>l[1].split(' ').includes(node));
  await page.evaluate(x=>location.hash='#/deep/'+x,node);
  await page.waitForTimeout(270);
  const links=await page.locator('#dpBody .il-card').evaluateAll(els=>els.map(el=>el.dataset.inlineDemo));
  rows.push([node,rec?.[0]||'',rec?.[2]||'',rec?.[3]||'',map.filter(x=>x[1]===node).length,links.join('|')]);
  assert.equal(links.join('|'),rec?.[0]||'',node);
 }
 save('case-links',rows);
 save('prompts',[['section','nodes','case','question'],...lessons]);
 const labs=[['lab','prompt','before','after','actions']];
 for(const [n,task,m] of [[7,'m1','mgmetrics'],[8,'c1','cpmetrics']]){
  const p=await b.newPage({offline:true});
  p.setDefaultTimeout(5000);
  await p.goto(url+'#/lab'+n);
  const box=p.locator('#v-lab'+n+' [data-poe="'+task+'"]');
  await box.waitFor({state:'visible'});
  await p.waitForTimeout(400);
  const read=async()=> (await p.locator('#'+m).innerText()).replace(/\s+/g,' ');
  const before=await read();
  await box.locator('input[value="B"]').check({force:true});
  await box.locator('[data-submit]').click();
  await box.locator('[data-verify]').click();
  await p.waitForTimeout(650);
  const after=await read();
  const log=await p.evaluate(()=>JSON.parse(localStorage.getItem('kg_poe_log_v1')||'[]').map(e=>e.act));
  labs.push([n,task,before,after,log.join('|')]);
  console.log(labs.at(-1));
  await p.close();
 }
 save('labs',labs);
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
