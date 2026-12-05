import {photoArchive} from './archive.js';
import {phaseAt, routeView, saveFix, OUTBOUND_AT, RETURN_AT} from './route.js';
import {generateVapidKeys} from '@mmmike/web-push/vapid';
import {sendPushNotification, isPushServiceEndpoint} from '@mmmike/web-push/send';

const MAX_BYTES = 1_500_000;
const MAX_BULK = 500;
const MAX_TOTAL_BYTES = 10_000_000_000;
const PHOTO_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const VIDEO_TYPES = { 'video/mp4': 'mp4', 'video/webm': 'webm' };
const MAX_VIDEO_BYTES = 75_000_000;
const hex = bytes => [...bytes].map(b=>b.toString(16).padStart(2,'0')).join('');
async function hash(value) { return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))); }
async function deviceAllowed(request, env) {
  const auth=request.headers.get('Authorization')||'';
  if(!auth.startsWith('Basic ')) return false;
  let credentials;
  try { credentials=atob(auth.slice(6)); } catch { return false; }
  if(!credentials.startsWith('bus:')) return false;
  const stored=await env.DB.prepare('SELECT token_hash FROM bus_device WHERE id=1').first();
  if(!stored) return false;
  const actual=await hash(credentials.slice(4));
  let difference=0;
  for(let i=0;i<64;i++) difference|=actual.charCodeAt(i)^stored.token_hash.charCodeAt(i);
  return difference===0;
}
async function pushKeys(env) {
  let keys=await env.DB.prepare('SELECT * FROM push_keys WHERE id=1').first();
  if(!keys) {
    const generated=await generateVapidKeys();
    await env.DB.prepare('INSERT OR IGNORE INTO push_keys (id,public_key,private_key) VALUES (1,?,?)')
      .bind(generated.publicKey,generated.privateKey).run();
    keys=await env.DB.prepare('SELECT * FROM push_keys WHERE id=1').first();
  }
  return keys;
}
async function notifyReview(env,id,kind) {
  const subscriptions=await env.DB.prepare('SELECT endpoint,subscription FROM push_subscriptions LIMIT 5').all();
  if(!subscriptions.results.length) return;
  const keys=await pushKeys(env);
  const payload={title:'New '+kind+' to review',body:'Tap to preview and approve or reject.',url:'/wepa-india-new-heights-2026/admin.html?photo='+id};
  await Promise.allSettled(subscriptions.results.map(async row=>{
    const delivered=await sendPushNotification(JSON.parse(row.subscription),payload,
      {publicKey:keys.public_key,privateKey:keys.private_key,subject:'https://maxmit81.github.io/wepa-india-new-heights-2026/'});
    if(!delivered) await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint=?').bind(row.endpoint).run();
  }));
}

function cors(request, env) {
  const origin = request.headers.get('Origin');
  return origin && origin === env.ALLOWED_ORIGIN ? {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Upload-Name, X-Upload-Caption, X-Upload-Filename, X-Upload-Size',
    'Vary': 'Origin'
  } : {};
}

function json(data, status, headers) {
  return Response.json(data, { status, headers: { ...headers, 'Cache-Control': 'no-store' } });
}

function validImage(mime, bytes) {
  if (mime === 'image/jpeg') return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (mime === 'image/png') return [137,80,78,71,13,10,26,10].every((x,i)=>bytes[i]===x);
  if (mime === 'image/webp') return String.fromCharCode(...bytes.slice(0,4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8,12)) === 'WEBP';
  return false;
}

async function adminAllowed(request, env) {
  const header = request.headers.get('Authorization') || '';
  if (!header.startsWith('Bearer ') || !env.ADMIN_TOKEN) return false;
  const encoder = new TextEncoder();
  const [given, expected] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(header.slice(7))),
    crypto.subtle.digest('SHA-256', encoder.encode(env.ADMIN_TOKEN))
  ]);
  const a = new Uint8Array(given), b = new Uint8Array(expected);
  let different = 0;
  for (let i=0; i<a.length; i++) different |= a[i] ^ b[i];
  return different === 0;
}


const objectKey = id => 'photos/' + id;
function offsetFrom(url) {
  const value = Number(url.searchParams.get('offset') || 0);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}
async function removePhotos(env, ids, pendingOnly = false) {
  const chunks = [];
  for (let i = 0; i < ids.length; i += 80) chunks.push(ids.slice(i, i + 80));
  // Hide first; leave failed deletions reserved and retryable until storage is removed.
  await env.DB.batch(chunks.map(chunk => env.DB.prepare(
    "UPDATE photos SET status='deleting' WHERE id IN (" + chunk.map(() => '?').join(',') + ") AND " +
    (pendingOnly ? "status='pending'" : "status IN ('pending','approved','rejected','deleting')")
  ).bind(...chunk)));
  const rows = await env.DB.batch(chunks.map(chunk => env.DB.prepare(
    "SELECT id FROM photos WHERE status='deleting' AND id IN (" + chunk.map(() => '?').join(',') + ')'
  ).bind(...chunk)));
  const removing = rows.flatMap(result => result.results.map(row => row.id));
  if (!removing.length) return 0;
  await env.PHOTOS.delete(removing.map(objectKey));
  const results = await env.DB.batch(chunks.map(chunk => env.DB.prepare(
    "DELETE FROM photos WHERE status='deleting' AND id IN (" + chunk.map(() => '?').join(',') + ')'
  ).bind(...chunk)));
  return results.reduce((sum, result) => sum + result.meta.changes, 0);
}
async function cleanupIncomplete(env) {
  // Upload handlers finish well before an hour; expired reservations are safe to reclaim.
  await env.DB.prepare("UPDATE photos SET status='deleting' WHERE status='uploading' AND created_at < datetime('now','-1 hour')").run();
  const rows = await env.DB.prepare("SELECT id FROM photos WHERE status='deleting' LIMIT 500").all();
  if (rows.results.length) await removePhotos(env, rows.results.map(row => row.id));
}

// AccuWeather credentials remain in the Worker secret store. Cache upstream calls
// across visitors to keep the forecast fresh without spending a request per page load.
async function accuWeather(path, key) {
  const response = await fetch('https://dataservice.accuweather.com' + path, {
    headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' }
  });
  if (!response.ok) throw new Error('AccuWeather returned ' + response.status);
  return response.json();
}
async function locationKey(env) {
  if (env.ACCUWEATHER_LOCATION_KEY) return env.ACCUWEATHER_LOCATION_KEY;
  const cache = caches.default;
  const cacheRequest = new Request('https://wepa-weather-cache.internal/location');
  const saved = await cache.match(cacheRequest);
  if (saved) return saved.text();
  const place = await accuWeather('/locations/v1/cities/geoposition/search?q=18.7616%2C73.3696', env.ACCUWEATHER_API_KEY);
  if (!place?.Key) throw new Error('AccuWeather location unavailable');
  await cache.put(cacheRequest, new Response(place.Key, { headers: { 'Cache-Control': 'public, max-age=2592000' } }));
  return place.Key;
}
async function weather(env) {
  const cache = caches.default;
  const cacheRequest = new Request('https://wepa-weather-cache.internal/today');
  const saved = await cache.match(cacheRequest);
  if (saved) return saved.json();
  if (!env.ACCUWEATHER_API_KEY) return null;
  const key = await locationKey(env);
  const [conditions, forecast] = await Promise.all([
    accuWeather('/currentconditions/v1/' + encodeURIComponent(key), env.ACCUWEATHER_API_KEY),
    accuWeather('/forecasts/v1/daily/1day/' + encodeURIComponent(key) + '?metric=true', env.ACCUWEATHER_API_KEY)
  ]);
  const current = conditions?.[0], day = forecast?.DailyForecasts?.[0];
  const result = {
    current: current?.Temperature?.Metric?.Value,
    high: day?.Temperature?.Maximum?.Value,
    low: day?.Temperature?.Minimum?.Value,
    description: current?.WeatherText,
    icon: current?.WeatherIcon,
    daytime: current?.IsDayTime,
    observedAt: current?.LocalObservationDateTime,
    link: current?.Link || day?.Link
  };
  if (![result.current, result.high, result.low].every(Number.isFinite)) throw new Error('AccuWeather returned incomplete temperatures');
  await cache.put(cacheRequest, Response.json(result, { headers: { 'Cache-Control': 'public, max-age=1800' } }));
  return result;
}

export default {
  async scheduled(event, env) { await cleanupIncomplete(env); },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const headers = cors(request, env);
    if (request.method === 'OPTIONS') {
      return request.headers.get('Origin') === env.ALLOWED_ORIGIN
        ? new Response(null, { status: 204, headers })
        : new Response('Forbidden', { status: 403 });
    }
    const isAdmin = path.startsWith('/api/admin/');
    if (isAdmin && !(await adminAllowed(request, env))) return json({ error: 'Incorrect review key.' }, 401, headers);
    if (request.method === 'POST' && path !== '/api/bus/location' && request.headers.get('Origin') !== env.ALLOWED_ORIGIN) {
      return json({ error: 'Open this form from the event website.' }, 403, headers);
    }
    try {
      if (path === '/api/weather' && request.method === 'GET') {
        const conditions = await weather(env);
        return conditions ? json(conditions, 200, headers) : json({ error: 'Weather service is awaiting its AccuWeather key.' }, 503, headers);
      }
      if (path === '/api/route' && request.method === 'GET') {
        const row = await env.DB.prepare('SELECT * FROM bus_route WHERE id=1').first();
        return json(routeView(Date.now(),row),200,headers);
      }
      if (path === '/api/bus/location' && request.method === 'POST') {
        if (!(await deviceAllowed(request,env))) return json({error:'Unauthorised device.'},401,headers);
        const row=await env.DB.prepare('SELECT sharing_enabled FROM bus_route WHERE id=1').first();
        if(!row?.sharing_enabled) return json([],200,headers);
        const input=await request.json();
        if(input?._type!=='location') return json([],200,headers);
        const observed=Number(input.tst)*1000;
        if(!Number.isFinite(observed)||Math.abs(Date.now()-observed)>120000) return json([],200,headers);
        const result=await saveFix(env,{latitude:input.lat,longitude:input.lon,accuracy:input.acc,speed:input.vel==null?null:Number(input.vel)/3.6});
        return json([],result.status===200||result.status===409?200:result.status,headers);
      }
      if (path === '/api/admin/route/config' && request.method === 'GET') {
        const [row,device]=await Promise.all([
          env.DB.prepare('SELECT sharing_enabled,fix_at FROM bus_route WHERE id=1').first(),
          env.DB.prepare('SELECT id FROM bus_device WHERE id=1').first()
        ]);
        return json({enabled:!!row?.sharing_enabled,configured:!!device,lastFix:row?.fix_at},200,headers);
      }
      if (path === '/api/admin/route/device' && request.method === 'POST') {
        const token=hex(crypto.getRandomValues(new Uint8Array(32)));
        await env.DB.prepare('INSERT INTO bus_device (id,token_hash) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash').bind(await hash(token)).run();
        await env.DB.prepare('UPDATE bus_route SET sharing_enabled=0 WHERE id=1').run();
        return json({username:'bus',password:token,endpoint:new URL('/api/bus/location',request.url).href},200,headers);
      }
      if (path === '/api/admin/route/sharing' && request.method === 'POST') {
        const {enabled}=await request.json();
        if(typeof enabled!=='boolean') return json({error:'Invalid setting.'},400,headers);
        if(enabled && !(await env.DB.prepare('SELECT id FROM bus_device WHERE id=1').first())) return json({error:'Set up the phone first.'},409,headers);
        await env.DB.prepare('UPDATE bus_route SET sharing_enabled=?,fix_at=NULL,updated_at=? WHERE id=1').bind(enabled?1:0,new Date().toISOString()).run();
        return json({enabled},200,headers);
      }
      if (path === '/api/admin/push/key' && request.method === 'GET') {
        const keys=await pushKeys(env); return json({publicKey:keys.public_key},200,headers);
      }
      if (path === '/api/admin/push/subscription' && request.method === 'POST') {
        const subscription=await request.json();
        if(!isPushServiceEndpoint(subscription?.endpoint)||typeof subscription.keys?.p256dh!=='string'||typeof subscription.keys?.auth!=='string')
          return json({error:'Invalid notification subscription.'},400,headers);
        await env.DB.prepare('INSERT INTO push_subscriptions(endpoint,subscription) VALUES (?,?) ON CONFLICT(endpoint) DO UPDATE SET subscription=excluded.subscription')
          .bind(subscription.endpoint,JSON.stringify(subscription)).run();
        return json({saved:true},200,headers);
      }
      if (path === '/api/admin/route/location' && request.method === 'POST') {
        const result=await saveFix(env,await request.json());
        return json(result,result.status,headers);
      }
      if (path === '/api/admin/route/state' && request.method === 'POST') {
        const {phase}=await request.json();
        const now=Date.now();
        if(!((phase==='arrived'&&now>=OUTBOUND_AT&&now<RETURN_AT)||
             (phase==='ended'&&now>=RETURN_AT)))
          return json({error:'This milestone is not available yet.'},400,headers);
        await env.DB.prepare('UPDATE bus_route SET phase=?,updated_at=? WHERE id=1')
          .bind(phase,new Date(now).toISOString()).run();
        return json({phase},200,headers);
      }
      if (path === '/api/health' && request.method === 'GET') {
        await env.DB.prepare('SELECT storage_key FROM photos LIMIT 1').first();
        await env.PHOTOS.head('health-check');
        return json({ ready: true, capacityBytes: MAX_TOTAL_BYTES }, 200, headers);
      }
      if (path === '/api/photos' && request.method === 'GET') {
        const offset = offsetFrom(url);
        const result = await env.DB.prepare("SELECT id, caption, uploader_name AS name, mime_type AS mime FROM photos WHERE status = 'approved' ORDER BY created_at DESC, id DESC LIMIT 61 OFFSET ?").bind(offset).all();
        return json({photos:result.results.slice(0,60),nextOffset:result.results.length > 60 ? offset + 60 : null},200,headers);
      }
      if (path === '/api/photos' && request.method === 'POST') {
        const form = await request.formData();
        const name = typeof form.get('name') === 'string' ? form.get('name').trim().slice(0,60) : '';
        if (!name) return json({ error: 'Please enter your name.' }, 400, headers);
        const file = form.get('photo');
        if (!(file instanceof File) || !PHOTO_TYPES[file.type] || file.size < 100 || file.size > MAX_BYTES) {
          return json({ error: 'The photo could not be compressed enough. Please try a smaller image.' }, 400, headers);
        }
        const signature = new Uint8Array(await file.slice(0,16).arrayBuffer());
        if (!validImage(file.type, signature)) return json({ error: 'That file does not appear to be a valid photo.' }, 400, headers);
        const id = crypto.randomUUID();

        const caption = String(form.get('caption') || '').trim().slice(0,140);
        const key = objectKey(id);
        // One SQL statement reserves space atomically, including concurrent uploads.
        const reservation = await env.DB.prepare(
          "INSERT INTO photos (id,original_name,mime_type,bytes,caption,uploader_name,storage_key,status) SELECT ?,?,?,?,?,?,?,'uploading' WHERE COALESCE((SELECT SUM(bytes) FROM photos WHERE status != 'rejected'),0) + ? <= ?"
        ).bind(id,file.name.slice(0,180),file.type,file.size,caption,name,key,file.size,MAX_TOTAL_BYTES).run();
        if (!reservation.meta.changes) return json({ error: 'The 10 GB photo space is full. Ask the organiser to delete unwanted photos.' }, 507, headers);
        try {
          await env.PHOTOS.put(key, file.stream(), { httpMetadata: { contentType: file.type } });
          const saved = await env.DB.prepare("UPDATE photos SET status='pending' WHERE id=? AND status='uploading'").bind(id).run();
          if (!saved.meta.changes) throw new Error('Upload reservation expired');
        } catch (error) {
          // Keep the reservation if cleanup fails; scheduled cleanup retries it.
          await env.PHOTOS.delete(key);
          await env.DB.prepare("DELETE FROM photos WHERE id=? AND status='uploading'").bind(id).run();
          throw error;
        }
        ctx?.waitUntil(notifyReview(env,id,'photo').catch(error=>console.error('Push failed',error)));
        return json({ id, status: 'pending' }, 201, headers);
      }
      if (path === '/api/videos' && request.method === 'POST') {
        const mime=(request.headers.get('Content-Type')||'').split(';')[0];
        const size=Number(request.headers.get('Content-Length')||request.headers.get('X-Upload-Size'));
        const name=(request.headers.get('X-Upload-Name')||'').trim().slice(0,60);
        const filename=(request.headers.get('X-Upload-Filename')||'video').slice(0,180);
        const caption=(request.headers.get('X-Upload-Caption')||'').trim().slice(0,140);
        if(!name||!VIDEO_TYPES[mime]||!Number.isSafeInteger(size)||size<1000||size>MAX_VIDEO_BYTES||!request.body)
          return json({error:'Choose an MP4 or WebM video up to 75 MB.'},400,headers);
        const reader=request.body.getReader();
        const first=await reader.read();
        if(first.done || (mime==='video/mp4' && String.fromCharCode(...first.value.slice(4,8))!=='ftyp') ||
          (mime==='video/webm' && ![26,69,223,163].every((b,i)=>first.value[i]===b)))
          return json({error:'Invalid video file.'},400,headers);
        let received=0;
        const stream=new ReadableStream({async pull(controller){const chunk=first.value; if(chunk){first.value=null;received+=chunk.length;controller.enqueue(chunk);return;}const next=await reader.read();if(next.done){if(received!==size)controller.error(Error('Video length mismatch'));else controller.close();}else{received+=next.value.length;if(received>size)controller.error(Error('Video too large'));else controller.enqueue(next.value);}},cancel(){reader.cancel();}});
        const id=crypto.randomUUID(),key=objectKey(id);
        const reservation=await env.DB.prepare(
          "INSERT INTO photos (id,original_name,mime_type,bytes,caption,uploader_name,storage_key,status) SELECT ?,?,?,?,?,?,?,'uploading' WHERE COALESCE((SELECT SUM(bytes) FROM photos WHERE status != 'rejected'),0) + ? <= ?"
        ).bind(id,filename,mime,size,caption,name,key,size,MAX_TOTAL_BYTES).run();
        if(!reservation.meta.changes)return json({error:'The 10 GB media space is full.'},507,headers);
        try {
          await env.PHOTOS.put(key,stream,{httpMetadata:{contentType:mime}});
          await env.DB.prepare("UPDATE photos SET status='pending' WHERE id=? AND status='uploading'").bind(id).run();
        } catch(error) {
          await env.PHOTOS.delete(key);
          await env.DB.prepare("DELETE FROM photos WHERE id=? AND status='uploading'").bind(id).run();
          throw error;
        }
        ctx?.waitUntil(notifyReview(env,id,'video').catch(error=>console.error('Push failed',error)));
        return json({id,status:'pending'},201,headers);
      }
      if (path === '/api/feedback' && request.method === 'POST') {
        const input = await request.json();
        const ratings = ['learning','speaking','connection','venue'].map(key => Number(input[key]));
        const ideas = String(input.ideas || '').trim();
        const name = String(input.name || '').trim().slice(0,60);
        if (ratings.some(n=>!Number.isInteger(n)||n<1||n>5) || !ideas || ideas.length>1000) {
          return json({ error: 'Please answer all five questions.' }, 400, headers);
        }
        await env.DB.prepare('INSERT INTO feedback (id, learning, speaking, connection, venue, ideas, name) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .bind(crypto.randomUUID(),...ratings,ideas,name).run();
        return json({ saved: true }, 201, headers);
      }
      const photoMatch = path.match(/^\/api\/photos\/([a-f0-9-]{36})\/image$/);
      const pendingMatch = path.match(/^\/api\/admin\/photos\/([a-f0-9-]{36})\/image$/);
      if (request.method === 'GET' && (photoMatch || pendingMatch)) {
        const id = (photoMatch || pendingMatch)[1];
        const photo = await env.DB.prepare('SELECT image_data, storage_key, mime_type, status FROM photos WHERE id = ?').bind(id).first();
        if (!photo || !['pending','approved'].includes(photo.status) || (!pendingMatch && photo.status !== 'approved')) return new Response('Not found', { status: 404, headers });
        const rangeHeader=photo.mime_type.startsWith('video/')?request.headers.get('Range'):null;
        const stored = photo.storage_key ? await env.PHOTOS.get(photo.storage_key,rangeHeader?{range:request.headers}:undefined) : null;
        const body = stored?.body || (photo.image_data ? new Uint8Array(photo.image_data) : null);
        if (!body) return new Response('Not found', { status: 404, headers });
        const partial=stored?.range && rangeHeader;
        const range=stored?.range;
        return new Response(body, {status:partial?206:200, headers: {
          ...headers, 'Content-Type': photo.mime_type, 'Content-Disposition': 'inline',
          ...(photo.mime_type.startsWith('video/')?{'Accept-Ranges':'bytes'}:{}),
          ...(partial?{'Content-Range':`bytes ${range.offset}-${range.offset+range.length-1}/${stored.size}`,'Content-Length':String(range.length)}:{}),
          'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store'
        } });
      }
      if (path === '/api/admin/submissions' && request.method === 'GET') {
        const offset = offsetFrom(url);
        const [photos, approved, feedback, usage] = await Promise.all([
          env.DB.prepare("SELECT id, caption, uploader_name AS name, mime_type AS mime, created_at AS createdAt FROM photos WHERE status IN ('pending','deleting') ORDER BY created_at DESC, id DESC LIMIT 501 OFFSET ?").bind(offset).all(),
          env.DB.prepare("SELECT id, caption, uploader_name AS name, mime_type AS mime, created_at AS createdAt FROM photos WHERE status='approved' ORDER BY created_at DESC, id DESC LIMIT 501 OFFSET ?").bind(offset).all(),
          env.DB.prepare('SELECT * FROM feedback ORDER BY created_at DESC LIMIT 100').all(),
          env.DB.prepare("SELECT COALESCE(SUM(bytes),0) AS usedBytes FROM photos WHERE status != 'rejected'").first()
        ]);
        return json({ pending: photos.results.slice(0,500), approved: approved.results.slice(0,500), nextOffset: photos.results.length > 500 || approved.results.length > 500 ? offset + 500 : null, storage: {usedBytes:usage.usedBytes, capacityBytes:MAX_TOTAL_BYTES}, feedback: feedback.results.map(row=>({ ...row, createdAt: row.created_at })) }, 200, headers);
      }
      if (path === '/api/admin/photos/archive' && request.method === 'GET') {
        async function* rows() {
          let offset = 0;
          while (true) {
            const result = await env.DB.prepare(
              "SELECT id, original_name, mime_type, caption, uploader_name, status, created_at, storage_key FROM photos WHERE status IN ('pending','approved') ORDER BY created_at, id LIMIT 100 OFFSET ?"
            ).bind(offset).all();
            yield* result.results;
            if (result.results.length < 100) break;
            offset += result.results.length;
          }
        }
        const stream = photoArchive(rows(), async photo => {
          if (photo.storage_key) return (await env.PHOTOS.get(photo.storage_key))?.body;
          const legacy = await env.DB.prepare('SELECT image_data FROM photos WHERE id=?').bind(photo.id).first();
          return legacy?.image_data ? [new Uint8Array(legacy.image_data)] : null;
        });
        return new Response(stream, {headers: {
          ...headers, 'Content-Type':'application/zip',
          'Content-Disposition':'attachment; filename="wepa-new-heights-photos.zip"',
          'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'
        }});
      }
      if (path === '/api/admin/storage/migrate' && request.method === 'POST' && env.MIGRATION_ENABLED === 'true') {
        const rows = await env.DB.prepare("SELECT id,image_data,mime_type FROM photos WHERE storage_key IS NULL AND image_data IS NOT NULL AND status IN ('pending','approved') LIMIT 5").all();
        let migrated = 0;
        for (const photo of rows.results) {
          const key = objectKey(photo.id);
          const original = new Uint8Array(photo.image_data);
          await env.PHOTOS.put(key, original, {httpMetadata:{contentType:photo.mime_type}});
          const copy = await env.PHOTOS.get(key);
          if (!copy) throw new Error('Migration verification failed');
          const hashes = await Promise.all([crypto.subtle.digest('SHA-256', original), crypto.subtle.digest('SHA-256', await copy.arrayBuffer())]);
          if (!new Uint8Array(hashes[0]).every((value, i) => value === new Uint8Array(hashes[1])[i])) throw new Error('Migration checksum mismatch');
          const result = await env.DB.prepare("UPDATE photos SET storage_key=?,image_data=NULL WHERE id=? AND storage_key IS NULL AND status IN ('pending','approved')").bind(key,photo.id).run();
          if (result.meta.changes) migrated++;
          else await env.PHOTOS.delete(key);
        }
        return json({migrated},200,headers);
      }
      if (path === '/api/admin/photos/bulk' && request.method === 'POST') {
        const input = await request.json();
        if (!['approve', 'delete'].includes(input.action) || !Array.isArray(input.ids) ||
            input.ids.length < 1 || input.ids.length > MAX_BULK ||
            input.ids.some(id => typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id))) {
          return json({ error: 'Choose between 1 and 500 photos and a valid action.' }, 400, headers);
        }
        const ids = [...new Set(input.ids)];
        if (input.action === 'delete') return json({action:'delete',changed:await removePhotos(env, ids)},200,headers);
        const statements = [];
        for (let i = 0; i < ids.length; i += 80) {
          const chunk = ids.slice(i, i + 80);
          const placeholders = chunk.map(() => '?').join(',');
          statements.push(input.action === 'delete'
            ? env.DB.prepare('DELETE FROM photos WHERE id IN (' + placeholders + ')').bind(...chunk)
            : env.DB.prepare("UPDATE photos SET status='approved', reviewed_at=? WHERE status='pending' AND id IN (" + placeholders + ')').bind(new Date().toISOString(), ...chunk));
        }
        const results = await env.DB.batch(statements);
        return json({ action: input.action, changed: results.reduce((sum, result) => sum + result.meta.changes, 0) }, 200, headers);
      }
      const reviewMatch = path.match(/^\/api\/admin\/photos\/([a-f0-9-]{36})$/);
      if (reviewMatch && request.method === 'POST') {
        const input = await request.json();
        if (input.action === 'delete') {
          const changed = await removePhotos(env, [reviewMatch[1]]);
          if (!changed) return json({ error: 'Photo not found or already deleted.' }, 404, headers);
          return json({ deleted: true }, 200, headers);
        }
        if (!['approve','reject'].includes(input.action)) return json({ error:'Invalid action' }, 400, headers);
        if (input.action === 'reject') {
          const changed = await removePhotos(env, [reviewMatch[1]], true);
          return json(changed ? {status:'rejected'} : {error:'Photo no longer pending.'}, changed ? 200 : 404, headers);
        }
        const status = 'approved';
        const photo = await env.DB.prepare("SELECT id FROM photos WHERE id=? AND status='pending'").bind(reviewMatch[1]).first();
        if (!photo) return json({ error:'Photo no longer pending.' }, 404, headers);
        const result = await env.DB.prepare("UPDATE photos SET status=?, reviewed_at=?, image_data=CASE WHEN ?='rejected' THEN NULL ELSE image_data END WHERE id=? AND status='pending'")
          .bind(status,new Date().toISOString(),status,reviewMatch[1]).run();
        if (!result.meta.changes) return json({ error:'Photo no longer pending.' }, 404, headers);
        return json({ status }, 200, headers);
      }
      return json({ error: 'Not found' }, 404, headers);
    } catch (error) {
      console.error('Off-site API failed:', error);
      return json({ error: 'Service temporarily unavailable. Please try again later.' }, 503, headers);
    }
  }
};
