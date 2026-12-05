import test from 'node:test';
import assert from 'node:assert/strict';
import {OUTBOUND_AT,RETURN_AT,routeView,saveFix} from '../src/route.js';

test('journey states follow India time and destination confirmations', () => {
  assert.equal(routeView(OUTBOUND_AT-1,null).phase,'countdown');
  assert.equal(routeView(OUTBOUND_AT,null).phase,'outbound');
  assert.equal(routeView(OUTBOUND_AT+1,{phase:'arrived'}).phase,'arrived');
  assert.equal(routeView(RETURN_AT,null).phase,'return');
  assert.equal(routeView(RETURN_AT+1,{phase:'ended'}).phase,'ended');
  assert.deepEqual(routeView(RETURN_AT,null).points.map(p=>p.name),['Athiva','Rabale','Bhandup','Office']);
});

test('old GPS is never labelled live', () => {
  const row={phase:'outbound',latitude:19.15,longitude:72.95,accuracy:12,fix_at:new Date(OUTBOUND_AT+2000).toISOString()};
  assert.equal(routeView(OUTBOUND_AT+4000,row).live,true);
  assert.equal(routeView(OUTBOUND_AT+200000,row).live,false);
  assert.equal(routeView(RETURN_AT+1000,row).live,false);
});

test('two accurate fixes near each destination confirm arrival', async () => {
  let row={phase:'outbound',arrival_hits:0};
  const env={DB:{prepare:sql=>({
    first:async()=>row,
    bind:(phase,lat,lon,accuracy,speed,fixAt,updatedAt,hits)=>({run:async()=>{row={phase,latitude:lat,longitude:lon,accuracy,speed,fix_at:fixAt,arrival_hits:hits};}})
  })}};
  const athiva={latitude:18.7616089,longitude:73.3695703,accuracy:12,speed:0};
  assert.equal((await saveFix(env,athiva,OUTBOUND_AT+1000)).phase,'outbound');
  assert.equal((await saveFix(env,athiva,OUTBOUND_AT+20000)).phase,'arrived');
  const office={latitude:19.1557891,longitude:72.8553327,accuracy:12,speed:0};
  assert.equal((await saveFix(env,office,RETURN_AT+1000)).phase,'return');
  assert.equal((await saveFix(env,office,RETURN_AT+20000)).phase,'ended');
  assert.equal((await saveFix(env,{...office,accuracy:1000},RETURN_AT+30000)).status,400);
});
