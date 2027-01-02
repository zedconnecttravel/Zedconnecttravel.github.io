/* ZED Connect 5.4 — directed airport-pair planning, approximate flying time. */
(function(g){
'use strict';
function distance(a,b,coords){
  const p=coords[a],q=coords[b];
  if(!p||!q)return null;
  const rad=Math.PI/180,x=(q[0]-p[0])*rad,y=(q[1]-p[1])*rad;
  const h=Math.sin(x/2)**2+Math.cos(p[0]*rad)*Math.cos(q[0]*rad)*Math.sin(y/2)**2;
  return 6371*2*Math.asin(Math.sqrt(Math.min(1,Math.max(0,h))));
}
// A rough gate-to-gate flight-time proxy, NOT a real block time: distance/800 km/h + 20 minutes.
function minutes(km){return Number.isFinite(km)&&km>=0?Math.max(20,Math.round(km/800*60+20)):null;}
function build(records,coords){
  const edges=new Map(),out=new Map(),incoming=new Map();
  for(const r of records){
    if(!r.origin||!r.destination||r.origin===r.destination)continue;
    const k=r.origin+'|'+r.destination;
    if(!edges.has(k))edges.set(k,{origin:r.origin,destination:r.destination,records:[],carriers:[],unknown:false});
    edges.get(k).records.push(r);
  }
  for(const e of edges.values()){
    e.carriers=[...new Set(e.records.map(r=>r.airline_code).filter(Boolean))];
    e.unknown=e.records.some(r=>!r.airline_code);
    e.dl=e.carriers.includes('DL');
    const supplied=e.records.find(r=>Number(r.distance_km)>0&&Number.isFinite(Number(r.distance_km)));
    // Prefer consistent geodesic distances across old and new imports; fall back to supplied distance.
    e.dist=distance(e.origin,e.destination,coords);
    if(e.dist===null&&supplied)e.dist=Number(supplied.distance_km);
    e.minutes=minutes(e.dist);
    if(!out.has(e.origin))out.set(e.origin,[]);
    if(!incoming.has(e.destination))incoming.set(e.destination,[]);
    out.get(e.origin).push(e);
    incoming.get(e.destination).push(e);
  }
  return {out,incoming};
}
function compare(a,b,sort){
  const metric=(x,y,desc)=>x==null?(y==null?0:1):y==null?-1:desc?y-x:x-y;
  let d=0;
  switch(sort){
    case 'total-desc':d=metric(a.total,b.total,true);break;
    case 'longest-asc':d=metric(a.longest,b.longest,false);break;
    case 'longest-desc':d=metric(a.longest,b.longest,true);break;
    case 'stops-asc':d=a.stops-b.stops;break;
    case 'stops-desc':d=b.stops-a.stops;break;
    case 'delta-first':d=Number(b.firstDL)-Number(a.firstDL)||Number(b.dl)-Number(a.dl);break;
    default:d=metric(a.total,b.total,false);
  }
  return d||metric(a.total,b.total,false)||a.stops-b.stops||(a.signature<b.signature?-1:a.signature>b.signature?1:0);
}
function findRoutes(graph,origins,destinations,opt={}){
  const {out,incoming}=graph;
  const maxLegs=Math.min(4,Math.max(1,Number(opt.maxStops||0)+1)),limit=opt.limit||40;
  const maxLeg=opt.maxLegMinutes??Infinity,maxTotal=opt.maxTotalMinutes??Infinity;
  const sort=opt.sort||'total-asc',mode=opt.mode||'all',partners=new Set(['DL',...(opt.partners||[])]);
  const targets=new Set(destinations),result=[],path=[],visited=new Set(),hops=new Map(),queue=[],terminal=new Map();
  let matched=0,unknown=0;
  const permitted=e=> (maxLeg===Infinity||(e.minutes!==null&&e.minutes<=maxLeg)) &&
    (mode==='delta-all'?e.dl:mode==='partners'?e.carriers.some(c=>partners.has(c)):mode==='named'?e.carriers.length>0:true);
  // Reverse reachability guarantees dead ends are pruned without dropping valid candidate paths.
  for(const t of targets){hops.set(t,0);queue.push(t);for(const e of incoming.get(t)||[]){if(!permitted(e))continue;if(!terminal.has(e.origin))terminal.set(e.origin,[]);terminal.get(e.origin).push(e);}}
  for(let i=0;i<queue.length;i++){
    const at=queue[i],h=hops.get(at);if(h>=maxLegs)continue;
    for(const e of incoming.get(at)||[])if(permitted(e)&&!hops.has(e.origin)){hops.set(e.origin,h+1);queue.push(e.origin);}
  }
  const cmp=(a,b)=>compare(a,b,sort);
  function accept(total,longest,dist,allKnown){
    matched++;if(!allKnown)unknown++;
    const r={stops:path.length-1,total:allKnown?total:null,longest:allKnown?longest:null,dist:allKnown?dist:null,firstDL:path[0].dl,dl:path.every(e=>e.dl),signature:''};
    if(result.length===limit&&cmp(r,result[result.length-1])>0)return;
    r.signature=path[0].origin+'|'+path.map(e=>e.destination).join('|');
    // Keep the globally best 40, never just the first 40 found.
    if(result.length===limit&&cmp(r,result[result.length-1])>=0)return;
    let l=0,h=result.length;
    while(l<h){const m=(l+h)>>1;if(cmp(r,result[m])<0)h=m;else l=m+1;}
    r.path=path.slice();r.legs=r.path;result.splice(l,0,r);if(result.length>limit)result.pop();
  }
  function walk(at,total,longest,dist,known){
    const remaining=maxLegs-path.length;
    if(remaining<=0||(hops.get(at)??Infinity)>remaining)return;
    for(const e of (remaining===1?terminal.get(at):out.get(at))||[]){
      if(visited.has(e.destination)||!permitted(e)||(mode==='delta-first'&&path.length===0&&!e.dl))continue;
      if((hops.get(e.destination)??Infinity)>remaining-1)continue;
      const nextKnown=known&&e.minutes!==null,nextTotal=total+(e.minutes??0);
      if(maxTotal!==Infinity&&(!nextKnown||nextTotal>maxTotal))continue;
      const nextLongest=Math.max(longest,e.minutes??0),nextDist=dist+(e.dist??0);
      path.push(e);
      if(targets.has(e.destination))accept(nextTotal,nextLongest,nextDist,nextKnown);
      else if(remaining>1){visited.add(e.destination);walk(e.destination,nextTotal,nextLongest,nextDist,nextKnown);visited.delete(e.destination);}
      path.pop();
    }
  }
  for(const origin of new Set(origins)){
    // A metro airport is never treated as a zero-leg itinerary.
    visited.add(origin);walk(origin,0,0,0,true);visited.delete(origin);
  }
  return {routes:result,matched,unknown};
}
g.ZED540={build,findRoutes,compare,distance,minutes};
})(typeof window==='undefined'?globalThis:window);
