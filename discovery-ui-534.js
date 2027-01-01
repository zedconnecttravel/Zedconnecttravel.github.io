/* ZED Connect 5.3.4: route topology only. Large airport-pair network is stored in IndexedDB. */
(()=>{
'use strict';
const $=s=>document.querySelector(s), E=window.ZED53;
let seed=[],network=[],extra=[],airportSet=new Set(),airlines=[],db=null, storageNote="", sessionOnly=false;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const get=(k)=>{try{return JSON.parse(localStorage.getItem(k)||'[]')}catch{return []}};
const put=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v));return true}catch{return false}};
const safeLink=u=>{try{let x=new URL(u);return ['https:','http:'].includes(x.protocol)?x.href:''}catch{return ''}};

// IndexedDB holds the large airport-pair network. localStorage remains reserved for small settings/data.
function openNetworkDB(){return new Promise((resolve,reject)=>{
  if(!('indexedDB' in window)){reject(Error('IndexedDB is unavailable in this browser.'));return;}
  const req=indexedDB.open('zed-connect-network',1);
  req.onupgradeneeded=()=>{const d=req.result;if(!d.objectStoreNames.contains('networks'))d.createObjectStore('networks');};
  req.onsuccess=()=>{db=req.result;db.onversionchange=()=>db.close();resolve(db);};
  req.onerror=()=>reject(req.error||Error('Could not open browser database.'));
  req.onblocked=()=>reject(Error('Database is blocked by another ZED Connect tab. Close other copies and retry.'));
});}
function dbGet(key){return new Promise((resolve,reject)=>{const tx=db.transaction('networks','readonly'),req=tx.objectStore('networks').get(key);req.onsuccess=()=>resolve(req.result||null);req.onerror=()=>reject(req.error||Error('Could not read saved network.'));});}
function dbPut(key,value){return new Promise((resolve,reject)=>{const tx=db.transaction('networks','readwrite');tx.objectStore('networks').put(value,key);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error||Error('Browser database write failed.'));tx.onabort=()=>reject(tx.error||Error('Browser database write was cancelled.'));});}
function dbDelete(key){return new Promise((resolve,reject)=>{const tx=db.transaction('networks','readwrite');tx.objectStore('networks').delete(key);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error||Error('Could not remove saved network.'));tx.onabort=()=>reject(tx.error||Error('Network removal was cancelled.'));});}
async function loadNetwork(){
  await openNetworkDB();
  const saved=await dbGet('airport-pairs');
  if(saved&&Array.isArray(saved.chunks)){const parts=await Promise.all(saved.chunks.map(dbGet));if(parts.some(x=>!Array.isArray(x)))throw Error('Saved network is incomplete');return parts.flat().map(([origin,destination,as_of])=>({origin,destination,as_of,airline_code:'',source:'WhatFliesWhere airport-pair snapshot (CC BY-NC 4.0)',kind:'network'}));}
  if(saved&&Array.isArray(saved.records))return saved.records;
  // One-time migration from the previous localStorage version, if it exists.
  const old=get('zed53network');
  if(Array.isArray(old)&&old.length){await dbPut('airport-pairs',{records:old,sourceName:'Migrated previous import',savedAt:new Date().toISOString()});try{localStorage.removeItem('zed53network')}catch{}return old;}
  return [];
}
function status(){
  const n=new Set(network.map(x=>x.origin+'|'+x.destination)).size;
  $('#dataStatus').innerHTML='<b>'+seed.length+' inherited carrier records · '+n.toLocaleString()+' imported airport pairs · '+extra.length+' personal records</b><p>Airport network data: '+(network.length?(sessionOnly?'loaded for this session only; not saved':'loaded on this device'):'not loaded')+'. Carrier coverage and current operation are not confirmed.</p>';
}
async function saveImport(records,kind,fileName){
  if(kind==='network'){
    network=records; sessionOnly=true;
    try {
      if(!db)await openNetworkDB();
      const old=await dbGet('airport-pairs');
      const chunks=[]; const prefix='pairs-'+Date.now()+'-'+Math.random().toString(36).slice(2)+'-';
      await new Promise((resolve,reject)=>{
        const tx=db.transaction('networks','readwrite'), store=tx.objectStore('networks');
        tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error||Error('Database transaction aborted'));tx.onerror=()=>reject(tx.error||Error('Database write failed'));
        for(let i=0;i<records.length;i+=2000){const key=prefix+i;chunks.push(key);store.put(records.slice(i,i+2000).map(r=>[r.origin,r.destination,r.as_of]),key);}
        store.put({chunks,sourceName:fileName,savedAt:new Date().toISOString()},'airport-pairs');
        if(old&&Array.isArray(old.chunks))old.chunks.forEach(k=>store.delete(k));
      });
      sessionOnly=false;storageNote='';
    }catch(e){storageNote=(e.name||'Error')+': '+e.message;}

  }else{
    if(!put('zed53extra',records))throw Error('Browser storage is full for personal carrier records. Remove older personal records or use a smaller file.');
    extra=records;
  }
  status();
}

// Dedicated parser for the WhatFliesWhere airport-pair snapshot. This dataset
// describes airport connectivity, not carrier-operated flights. Do not route it
// through the carrier-record normalizer, which may reject its header/schema.
function parseCSVRows(text){
  const rows=[];let row=[],value='',quoted=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(c==='"'){if(quoted&&text[i+1]==='"'){value+='"';i++;}else quoted=!quoted;}
    else if(c===','&&!quoted){row.push(value);value='';}
    else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&text[i+1]==='\n')i++;row.push(value);if(row.some(v=>v!==''))rows.push(row);row=[];value='';}
    else value+=c;
  }
  if(quoted)throw Error('CSV contains an unclosed quoted field.');
  row.push(value);if(row.some(v=>v!==''))rows.push(row);
  return rows;
}
function normalizeAirportNetworkCSV(text,fileName){
  const rows=parseCSVRows(text);if(!rows.length)throw Error('The CSV is empty.');
  const headers=rows.shift().map((v,i)=>String(v||'').replace(/^\uFEFF/,'').trim().toLowerCase());
  const index=Object.fromEntries(headers.map((h,i)=>[h,i]));
  const from=index.from_iata??index.origin??index.from;
  const to=index.to_iata??index.destination??index.to;
  const date=index.as_of??index.asof??index.snapshot_date;
  if(from===undefined||to===undefined||date===undefined)throw Error('Airport-pair CSV needs from_iata, to_iata, and as_of columns. Found: '+headers.join(', '));
  const source='WhatFliesWhere airport-pair snapshot (CC BY-NC 4.0)';
  const records=[];let bad=0;const seen=new Set();
  for(const cells of rows){
    const origin=String(cells[from]||'').trim().toUpperCase();
    const destination=String(cells[to]||'').trim().toUpperCase();
    const as_of=String(cells[date]||'').trim();
    if(!/^[A-Z]{3}$/.test(origin)||!/^[A-Z]{3}$/.test(destination)||origin===destination||!/^\d{4}-\d{2}-\d{2}$/.test(as_of)){bad++;continue;}
    const d=new Date(as_of+'T00:00:00Z');if(Number.isNaN(d.getTime())||d.toISOString().slice(0,10)!==as_of){bad++;continue;}
    const key=origin+'|'+destination;if(seen.has(key)){bad++;continue;}seen.add(key);
    records.push({origin,destination,airline_code:'',source,as_of,kind:'network'});
  }
  if(!records.length)throw Error('No valid airport pairs were found. Check the IATA codes and as_of dates.');
  return {records,bad,sourceName:fileName||'Airport-pair CSV'};
}

function renderLeg(l){
  let labels=l.carriers.length?l.carriers.map(c=>esc(c)+' · '+esc(airlines.find(a=>a.code_as_shown===c)?.airline_as_shown||'Carrier name not in directory')).join('<br>'):'Airline not included in airport-pair dataset';
  let sources=[...new Set(l.records.map(r=>r.source).filter(Boolean))];
  return '<div class="leg"><b>'+esc(l.records[0].origin)+' → '+esc(l.records[0].destination)+'</b><p>'+labels+'</p>'+(l.unknown?'<small class="warn">Operating airline unknown for at least one record.</small>':'')+'<small>'+l.records.map(r=>esc(r.kind==='network'?'Airport network snapshot':r.kind==='seed'?'Inherited source-linked record':'Personal import')+' · '+esc(r.as_of||'date not supplied')).join('<br>')+'</small>'+sources.map(s=>{let u=safeLink(s);return u?'<a target="_blank" rel="noopener noreferrer" href="'+esc(u)+'">Check route source ↗</a>':'<small>Source: '+esc(s)+'</small>'}).join('')+'</div>';
}
function render(routes,from,to){
  let html='<div class="card"><span class="tag warn">PLANNING CANDIDATES ONLY</span><h2>'+esc(from.join(' / ')+' → '+to.join(' / '))+'</h2><p>'+routes.length+' displayed · up to 2 connections. Delta sorting applies only where every leg has a Delta record.</p></div>';
  if(!routes.length)html+='<div class="card"><h2>No matching path in loaded data</h2><p>This does not mean no flights operate. Import the worldwide airport-pair file below or add sourced carrier records. Check current schedules independently.</p></div>';
  for(let r of routes){let codes=[r.path[0].origin,...r.path.map(e=>e.destination)];html+='<article class="card"><span class="tag '+(r.dl?'':'warn')+'">'+(r.dl?'DELTA RECORD ON EVERY LEG · NOT CONFIRMED':'CANDIDATE · CARRIER / ELIGIBILITY NOT CONFIRMED')+'</span><h2>'+esc(codes.join(' → '))+'</h2><small>'+r.stops+' stop'+(r.stops===1?'':'s')+(r.dist?' · '+Math.round(r.dist).toLocaleString()+' km airport-pair distance (not duration)':'')+'</small>'+r.legs.map(renderLeg).join('')+'<p><small>Each named carrier is a route record, not an agreement, operating-carrier confirmation or flight on your selected date. Separate listings may be needed.</small></p></article>';}
  html+='<p>Routes are geographic candidates only. Verify schedules, connection times, listing, baggage, immigration and eligibility before travel. Delta priority does not establish availability.</p>';
  $('#result').innerHTML=html;
}
function search(){
  let a=$('#origin').value.trim(),b=$('#destination').value.trim();
  if(!a||!b){$('#result').textContent='Enter an origin and destination.';return;}
  let from=chosen(a),to=chosen(b);
  if(!from.length||!to.length){$('#result').innerHTML='<div class="card"><b>Choose a specific airport or exact city</b><p>Origin: '+esc(matchesAirport(a).slice(0,8).map(x=>x.code+' '+x.city).join(', ')||'none')+'</p><p>Destination: '+esc(matchesAirport(b).slice(0,8).map(x=>x.code+' '+x.city).join(', ')||'none')+'</p></div>';return;}
  let f=from.map(x=>x.code),t=to.map(x=>x.code);
  if(f.every(x=>t.includes(x))&&t.every(x=>f.includes(x))){$('#result').textContent='Origin and destination resolve to the same airport group.';return;}
  let records=[...seed,...network,...extra],paths=E.findRoutes(records,f,t,Number($('#maxStops').value),40);
  render(paths,f,t);
}
function setup(){
  let home=$('#home'),panel=document.createElement('div');panel.className='card';
  panel.innerHTML='<h2>Worldwide route data · V5.3.4</h2><div id="dataStatus">Loading…</div><label>Maximum stops<select id="maxStops"><option value="0">Nonstop only</option><option value="1">Up to 1 stop</option><option value="2" selected>Up to 2 stops</option></select></label><p>Import a current airport-pair CSV for worldwide discovery. The app does not automatically download or refresh it.</p><a href="https://whatflieswhere.com/data/routes" target="_blank" rel="noopener noreferrer">Download worldwide route CSV ↗</a><label>Import airport-pair CSV<input type="file" id="networkFile" accept=".csv,text/csv"></label><label>Import carrier route CSV<input type="file" id="carrierFile" accept=".csv,text/csv"></label><button class="secondary" id="clearNetwork">Remove imported airport network</button><p><small>Noncommercial data: WhatFliesWhere, CC BY-NC 4.0. Source: <a href="https://whatflieswhere.com/data/routes" target="_blank" rel="noopener noreferrer">whatflieswhere.com/data/routes</a>. Airport-pair file contains no airlines, schedules or fares. Do not publish personal agreement data.</small></p><div id="importStatus" role="status" aria-live="polite"></div>';
  home.insertBefore(panel,$('#result'));
  let st=document.createElement('style');st.textContent='.leg{border-left:3px solid #65cfc2;padding:8px 12px;margin:12px 0}.leg p{margin:5px 0}.leg small,.leg a{display:block;margin:5px 0}#importStatus{overflow-wrap:anywhere}';document.head.appendChild(st);
  $('#search').onclick=search;
  $('#clearNetwork').onclick=async()=>{let b=$('#clearNetwork');b.disabled=true;try{if(!db)await openNetworkDB();const old=await dbGet('airport-pairs');await dbDelete('airport-pairs');if(old&&Array.isArray(old.chunks))for(const k of old.chunks)await dbDelete(k);network=[];sessionOnly=false;storageNote='';try{localStorage.removeItem('zed53network')}catch{};status();$('#importStatus').textContent='Airport network removed from this device.';}catch(e){$('#importStatus').textContent='Could not remove network: '+e.message;}finally{b.disabled=false;}};
  $('#networkFile').onchange=ev=>{let f=ev.target.files[0];$('#importStatus').textContent=f?'Selected '+f.name+' · '+(f.size/1048576).toFixed(2)+' MB. Import starts automatically.':'No file selected.';};
  for(let [id,kind] of [['networkFile','network'],['carrierFile','manual']])$('#'+id).onchange=async ev=>{
    try{
      let file=ev.target.files[0];if(!file)return;
      if(kind==='network')$('#importStatus').textContent='Reading '+file.name+'…';
      const raw=await file.text();
      $('#importStatus').textContent='Parsing '+file.name+' ('+(raw.length).toLocaleString()+' characters)…';
      let result;
      if(kind==='network') result=normalizeAirportNetworkCSV(raw,file.name);
      else result=E.normalize(E.parseCSV(raw),airportSet,kind);
      if(!result.records.length)throw Error('No valid records found in the selected file.');
      $('#importStatus').textContent='Saving '+result.records.length.toLocaleString()+' validated records to IndexedDB…';
      await saveImport(result.records,kind==='network'?'network':'manual',file.name);
      const savedCount=kind==='network'?network.length:extra.length;
      $('#importStatus').textContent=kind==='network'?(sessionOnly?'Loaded '+savedCount.toLocaleString()+' pairs for this session only. Offline save failed: '+storageNote:'Import successful: '+savedCount.toLocaleString()+' pairs saved in IndexedDB. '+result.bad+' rows skipped. Search again.'):'Personal records saved: '+savedCount;
      if(kind==='network')ev.target.value='';
    }catch(e){let msg=e&&e.message?e.message:String(e);if(e&&(/quota|storage|disk|space/i.test(msg)))msg+=' Safari may be low on available site storage. Keep the original CSV and retry after closing duplicate ZED Connect tabs.';$('#importStatus').textContent='Import failed: '+msg;}
  };
  status();if($('#destination').value.trim())search();
}
const norm=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
const countries=typeof Intl.DisplayNames==='function'?new Intl.DisplayNames(['en'],{type:'region'}):null;
function country(a){return countries?countries.of(a.country):a.country;}
function matchesAirport(q){q=norm(q);if(!q)return [];const scored=airportData.map(a=>{let c=norm(a.code),city=norm(a.city),n=norm(a.name),co=norm(country(a)),cc=norm(a.country);let score=c===q?0:city===q?1:n===q?2:c.startsWith(q)?3:city.startsWith(q)?4:n.startsWith(q)?5:(city+' '+n+' '+co+' '+cc).includes(q)?6:99;return {a,score};}).filter(x=>x.score<99).sort((x,y)=>x.score-y.score||x.a.code.localeCompare(y.a.code));return scored.slice(0,30).map(x=>x.a);}
const metro={london:['LHR','LGW','LCY','LTN','STN','SEN'],lon:['LHR','LGW','LCY','LTN','STN','SEN'],paris:['CDG','ORY'],par:['CDG','ORY'],manila:['MNL'],tokyo:['HND','NRT'],tyo:['HND','NRT'],seoul:['ICN','GMP'],sel:['ICN','GMP'],'new york':['JFK','LGA','EWR'],nyc:['JFK','LGA','EWR'],washington:['DCA','IAD','BWI'],was:['DCA','IAD','BWI']};
function chosen(q){let m=matchesAirport(q),n=norm(q);if(metro[n])return metro[n].map(c=>airportData.find(a=>a.code===c)).filter(Boolean);let exact=m.filter(a=>[a.code,a.city,a.name].some(v=>norm(v)===n));if(exact.length)return exact;let city=m.filter(a=>norm(a.city).startsWith(n+' ('));if(city.length)return city;return m.length===1?m:[];}
function hint(id){let q=$('#'+id).value.trim(),m=chosen(q),el=$('#'+id+'Hint');el.textContent=!q?'Enter a city or airport code.':!airportData.length?'Airport directory unavailable.':m.length?m.map(a=>a.code+' · '+a.city+' · '+country(a)).join(' | '):'Type a more specific city or airport code.';}
let airportData=[];
['origin','destination'].forEach(id=>$('#'+id).addEventListener('input',()=>hint(id)));
Promise.all([
  fetch('routes.json').then(r=>{if(!r.ok)throw Error('route file');return r.json();}),
  fetch('airports.json').then(r=>r.json()),
  fetch('airlines.json').then(r=>r.json())
]).then(async([s,a,l])=>{
  airportData=a;airportSet=new Set(a.map(x=>x.code));airlines=l;
  seed=E.normalize(s,airportSet,'seed').records;
  try{network=await loadNetwork();}catch(e){storageNote=(e.name||'Error')+': '+e.message;}
  extra=get('zed53extra');
  let legacy=get('zed51legs');if(legacy.length)extra.push(...E.normalize(legacy,airportSet,'legacy import').records);
  setup();if(storageNote)$('#importStatus').textContent='Database startup: '+storageNote;hint('origin');hint('destination');
}).catch(e=>{$('#result').textContent='Route data unavailable. '+(e&&e.message?e.message:'Open online once and reload.');});
})();
