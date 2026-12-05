export const OUTBOUND_AT = Date.parse('2026-12-07T09:00:00+05:30');
export const RETURN_AT = Date.parse('2026-12-10T12:00:00+05:30');
const POINTS = [
  {name:'Office', detail:'Romell Tech Park', color:'blue', lat:19.1557891, lon:72.8553327},
  {name:'Bhandup', detail:'Pumping Station', color:'green', lat:19.1537296, lon:72.956633},
  {name:'Rabale', detail:'Railway Station', color:'yellow', lat:19.1365774, lon:73.0027992},
  {name:'Athiva', detail:'Resort', color:'red', lat:18.7616089, lon:73.3695703}
];
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const radians = x => x * Math.PI / 180;
export function km(a,b) {
  const dLat=radians(b.lat-a.lat), dLon=radians(b.lon-a.lon);
  const sin=Math.sin(dLat/2)**2+Math.cos(radians(a.lat))*Math.cos(radians(b.lat))*Math.sin(dLon/2)**2;
  return 12742*Math.asin(Math.sqrt(sin));
}
export function phaseAt(now, stored) {
  if (now < OUTBOUND_AT) return 'countdown';
  if (now >= RETURN_AT) return stored === 'ended' ? 'ended' : 'return';
  return stored === 'arrived' ? 'arrived' : 'outbound';
}
export function routeView(now, row) {
  const phase=phaseAt(now, row?.phase);
  const points=(phase==='return'||phase==='ended'?[...POINTS].reverse():POINTS)
    .map(({name,detail,color})=>({name,detail,color}));
  const result={phase,points,progress:phase==='arrived'||phase==='ended'?1:0,next:null,etaMinutes:null,updatedAt:null,live:false};
  if (phase==='countdown'||phase==='arrived'||phase==='ended'||row?.sharing_enabled===0) return result;
  const fixAt=Date.parse(row?.fix_at||'');
  const scheduledStart=phase==='return'?RETURN_AT:OUTBOUND_AT;
  if (!Number.isFinite(fixAt)||fixAt<scheduledStart||now-fixAt>180000 || fixAt>now+30000) return result;
  const lat=Number(row.latitude), lon=Number(row.longitude), accuracy=Number(row.accuracy);
  if (!Number.isFinite(lat)||!Number.isFinite(lon)||!Number.isFinite(accuracy)||accuracy>100) return result;
  const route=phase==='return'?[...POINTS].reverse():POINTS;
  const here={lat,lon};
  // The strip is an indicative route. Project each GPS fix onto the nearest
  // straight segment; the position is never presented as road navigation.
  let closest={distance:Infinity, position:0};
  for(let i=0;i<route.length-1;i++) {
    const a=route[i],b=route[i+1];
    const xScale=Math.cos(radians((a.lat+b.lat)/2));
    const vx=(b.lon-a.lon)*xScale, vy=b.lat-a.lat;
    const t=clamp(((lon-a.lon)*xScale*vx+(lat-a.lat)*vy)/(vx*vx+vy*vy),0,1);
    const projected={lat:a.lat+vy*t,lon:a.lon+(b.lon-a.lon)*t};
    const distance=km(here,projected);
    if(distance<closest.distance) closest={distance,position:i+t};
  }
  const position=clamp(closest.position,0,2.999);
  const nextIndex=Math.floor(position)+1;
  const remaining=km(here,route[nextIndex]);
  const speed=Number(row.speed);
  const pace=Number.isFinite(speed)&&speed>=4&&speed<=30?clamp(speed*3.6,22,60):35;
  result.progress=clamp(position/3,0,0.99);
  result.next=points[nextIndex];
  result.etaMinutes=clamp(Math.round(remaining*1.4/pace*60),2,240);
  result.updatedAt=new Date(fixAt).toISOString();
  result.live=true;
  return result;
}
export async function saveFix(env, input, now=Date.now()) {
  const lat=Number(input.latitude),lon=Number(input.longitude),accuracy=Number(input.accuracy),speed=input.speed==null?null:Number(input.speed);
  if(!Number.isFinite(lat)||lat<18||lat>20||!Number.isFinite(lon)||lon<72||lon>74||!Number.isFinite(accuracy)||accuracy<0||accuracy>100||speed!=null&&(!Number.isFinite(speed)||speed<0||speed>60))
    return {error:'GPS fix is inaccurate or outside the route area.',status:400};
  const stored=await env.DB.prepare('SELECT * FROM bus_route WHERE id=1').first();
  const phase=phaseAt(now,stored?.phase);
  if(phase==='countdown'||phase==='arrived'||phase==='ended') return {error:'Location sharing is not active in this phase.',status:409};
  const destination=phase==='return'?POINTS[0]:POINTS[3];
  const near=km({lat,lon},destination)<0.35;
  const hits=near?(stored?.phase===phase?stored.arrival_hits||0:0)+1:0;
  const nextPhase=hits>=2?(phase==='return'?'ended':'arrived'):phase;
  await env.DB.prepare('UPDATE bus_route SET phase=?,latitude=?,longitude=?,accuracy=?,speed=?,fix_at=?,updated_at=?,arrival_hits=? WHERE id=1')
    .bind(nextPhase,lat,lon,accuracy,speed,new Date(now).toISOString(),new Date(now).toISOString(),hits).run();
  return {phase:nextPhase,status:200};
}
