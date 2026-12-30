const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright-core');

// node verify.cjs <folder containing index.html, kg_nodes.csv, kg_edges.csv from commit f6fa779>
const site = path.resolve(process.argv[2] || '.');
const paper = path.resolve(process.argv[3] || site);
const csv = name => fs.readFileSync(path.join(paper,name), 'utf8')
  .trim().split(/\r?\n/).slice(1).map(line => line.split(','));
const ids = csv('kg_nodes.csv').map(row => row[0]).sort();
const pairs=csv('kg_edges.csv');
const edges = [...pairs].sort();
const order={};
for(const id of ids){
  const stack=[id], visited=new Set();
  while(stack.length){
    const v=stack.pop(); if(visited.has(v)) continue;
    visited.add(v);
    stack.push(...pairs.filter(e=>e[1]===v).map(e=>e[0]).reverse());
  }
  order[id]=[...visited];
}
const save=(name,data)=>fs.writeFileSync(path.join(__dirname,name+'.csv'),data.map(r=>r.map(v=>JSON.stringify(String(v))).join(',')).join('\n')+'\n');

const direct = Object.fromEntries(ids.map(id => [id, edges.filter(([,b]) => b === id).map(([a]) => a).sort()]));
const paths = [];
function walk(id, path) {
  assert(!path.includes(id), 'cycle');
  const next = edges.filter(([a]) => a === id).map(([,b]) => b);
  if (!next.length) paths.push([...path,id]);
  for (const target of next) walk(target, [...path,id]);
}
for (const id of ids) if (!direct[id].length) walk(id, []);
const len = Math.max(...paths.map(p => p.length));
console.log('nodes in longest path and number of ties', len, paths.filter(p => p.length === len).length);
// Compute upstream membership from the edge table including the selected node.
const upstream = {};
for (const id of ids) {
  const reached = new Set([id]);
  for (const x of reached) for (const before of direct[x]) reached.add(before);
  upstream[id] = [...reached];
  assert.deepEqual([...upstream[id]].sort(), [...order[id]].sort());
}
async function audit(browser, file) {
  const page = await browser.newPage({offline:true});
  page.setDefaultTimeout(15000);
  const exceptions = [];
  page.on('pageerror', e => exceptions.push(e.message));
  await page.goto(pathToFileURL(path.join(site, file)).href + '#/quiz');
  await page.waitForSelector('#kgqStart');
  const data = await page.evaluate(() => {
    const quiz = document.querySelector('#kgqCh');
    const units = [];
    for (const opt of quiz.options) {
      if (!+opt.value) continue;
      quiz.value = opt.value;
      document.querySelector('#kgqStart').click();
      document.querySelector('#kgqSubmit').click();
      const unit = +opt.value === -1 ? 'S' : opt.value;
      const count = document.querySelectorAll('#kgqList .kgq-q').length;
      const rows = JSON.parse(localStorage.kg_quiz_v1).wrong.filter(r => r.nodeId.startsWith(unit+'-'));
      if (rows.length !== count) throw Error('unit count  '+unit);
      const covered = [...new Set(rows.map(r => r.nodeId))];
      units.push([unit, rows.filter(r=>r.type==='choice').length, rows.filter(r=>r.type==='fill').length,
        count, covered.length, KG.nodes.filter(n=>n.id.startsWith(unit+'-') && !covered.includes(n.id)).map(n=>n.id)]);
    }
    const all = JSON.parse(localStorage.kg_quiz_v1).wrong.map(r => [r.qid,r.nodeId,r.type]).sort();
    return {units, all, nodes: KG.nodes.map(n => n.id).sort(),
      links: KG.nodes.flatMap(n => n.pre.map(a => [a,n.id])).sort()};
  });
  assert.deepEqual(data.nodes,ids);
  assert.deepEqual(data.links,edges);
  assert.equal(new Set(data.all.map(r => r[0])).size,55);
  console.log('bank',await page.evaluate(()=>Object.fromEntries(Object.entries(window.__poeBank).map(([k,v])=>[k,v.map(x=>x.id)]))));
  await page.evaluate(() => {location.hash='#/graph'});
  await page.waitForSelector('#kg .nd.weak',{state:'attached'});
  const validation = await page.evaluate(({ids,direct,upstream,order})=>{
    const key = 'kg_quiz_v1';
    const initial = JSON.parse(localStorage.getItem(key));
    // The quiz shuffles items. Fix the record order before selecting representatives and replaying the log.
    initial.wrong.sort((a,b)=>a.qid<b.qid ? -1 : a.qid>b.qid ? 1 : 0);
    const samples = new Map(initial.wrong.map(r=>[r.nodeId,r]));
    const read = selector => [...document.querySelectorAll(selector)].map(c=>c.dataset.go).sort();
    const rows=[], tests=[], checks=[];
    const check = (id,records,kind) => {
      const nodes=new Set(records.map(r=>r.nodeId));
      const candidates = order[id].filter(x=>nodes.has(x));
      const expected=candidates.slice(0,6);
      localStorage.setItem(key,JSON.stringify({...initial,wrong:records}));
      if(document.querySelector('.kd-id')?.textContent===id) KG.show(id);
      KG.show(id);
      const shown=[...document.querySelectorAll('.kd-wkchip[data-go]')].map(x=>x.dataset.go);
      const structural=read('.chip.up[data-go]');
      if (document.querySelector('.kd-id')?.textContent!==id || structural.join()!==direct[id].join() || shown.join()!==expected.join()) throw Error(JSON.stringify({id,kind,expected,shown,structural}));
      const row=[kind,id,records.map(x=>x.qid).join('|'),candidates.join('|'),expected.join('|'),shown.join('|'),structural.join('|')];
      (kind==='one'||kind==='empty'?rows:tests).push(row);
      return expected.length;
    };
    let hit=0,absent=0;
    for (const record of samples.values()) for(const id of ids) check(id,[record],'one')?hit++:absent++;
    for (const id of ids) {
      check(id,[],'empty');
      const seq=order[id].filter(n=>samples.has(n));
      // Reverse the record order to separate the display rule from entry order.
      for (let k=2;k<=Math.min(7,seq.length);k++) check(id,seq.slice(0,k).reverse().map(x=>samples.get(x)),'prefix'+k);
      check(id,initial.wrong,'all55');
      if (samples.has(id)) check(id,initial.wrong.filter(r=>r.nodeId!==id),'omit-current');
    }
    localStorage.setItem(key,JSON.stringify(initial));    KG.markWeak();
    const flags=[...document.querySelectorAll('#kg .nd.weak')].map(n=>n.dataset.id).sort();
    if (flags.join()!==[...samples.keys()].sort().join()) throw Error('initial flags');
    return {sources:samples.size,hit,absent,empty:ids.length,rows,tests};
  },{ids,direct,upstream,order});
  await page.evaluate(() => {location.hash='#/quiz'});
  await page.reload();
  await page.waitForSelector('#kgqStart');
  await page.click('[data-tab=wrong]');
  const replay=await page.evaluate(()=>{
    const records=()=>JSON.parse(localStorage.kg_quiz_v1).wrong;
    const total=records().length;
    const replayRows=[];let kept=0,removed=0;
    for (let i=0;i<total;i++) {
      const entry=records()[0], card=document.querySelector('.kgq-w[data-w="0"]');
      if (entry.nodeId!==card.querySelector('.kgq-go-node')?.dataset.nid) throw Error('item link');
      if (entry.type==='fill') {
        card.querySelector('input').value=entry.v;
        card.querySelector('.kgq-rw-submit').click();
      } else card.querySelectorAll('.kgq-rw-opt')[entry.correctIndex].click();
      const rest=records();
      if (rest.length!==total-i-1 || rest.some(r=>r.qid===entry.qid)) throw Error('correction record');
      const expected=[...new Set(rest.map(r=>r.nodeId))].sort();
      const flags=[...document.querySelectorAll('#kg .nd.weak')].map(n=>n.dataset.id).sort();
      if (expected.join()!==flags.join()) throw Error('node flags');
      replayRows.push([i+1,entry.qid,entry.nodeId,expected.join("|"),flags.join("|")]);if (expected.includes(entry.nodeId)) kept++; else removed++;
    }
    return {replayRows,total,kept,removed,remaining:records().length};
  });
  assert.deepEqual(exceptions,[]);
  const header=['condition','current','item_ids','candidates','expected','observed','direct'];
  save('single',[header,...validation.rows.filter(r=>r[0]==='one')]);
  save('empty',[header,...validation.rows.filter(r=>r[0]==='empty')]);
  save('multiple',[header,...validation.tests]);
  save('corrections',[['step','item','node','expected_flags','observed_flags'],...replay.replayRows]);
  save('mapping',[['item','node','type'],...data.all]);
  console.log('multi',validation.tests.length);
  delete validation.rows;delete validation.tests;delete replay.replayRows;
  await page.close();
  console.log(file, JSON.stringify(data.units),validation,replay);
  return {...data,validation,replay};
}
(async()=>{
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try {
    console.log('Edge', browser.version());
    await audit(browser,'index.html');
    console.log('Checks complete');
  } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});


