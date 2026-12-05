(() => {
  const status=document.getElementById('busStatus');
  const start=document.getElementById('startBus'),stop=document.getElementById('stopBus');
  const setup=document.getElementById('setupBus'),credentials=document.getElementById('busCredentials');
  const tell=message=>status.textContent=message;
  async function refresh() {
    try {
      const response=await authorizedFetch('/api/admin/route/config');
      if(!response.ok) throw Error('Could not check bus sharing.');
      const state=await response.json();
      start.hidden=state.enabled; stop.hidden=!state.enabled;
      start.disabled=!state.configured;
      tell(state.enabled ? 'Sharing enabled. Last bus update: '+(state.lastFix||'waiting for your phone') : 'Sharing is off. The site will ignore location updates until you start.');
    } catch(error) { tell(error.message); }
  }
  setup.addEventListener('click',async()=>{
    if(!confirm('Set up a new phone connection? This replaces any previous phone password and turns sharing off.'))return;
    setup.disabled=true;
    try {
      const response=await authorizedFetch('/api/admin/route/device',{method:'POST'});
      if(!response.ok)throw Error('Could not set up the phone.');
      const config=await response.json();
      credentials.hidden=false;
      credentials.querySelector('[data-field="endpoint"]').textContent=config.endpoint;
      credentials.querySelector('[data-field="username"]').textContent=config.username;
      credentials.querySelector('[data-field="password"]').textContent=config.password;
      tell('Enter these in OwnTracks on your Android phone. The password is shown only now.');
      start.disabled=false; stop.hidden=true; start.hidden=false;
    } catch(error) { tell(error.message); }
    finally { setup.disabled=false; }
  });
  async function setSharing(enabled) {
    start.disabled=true;stop.disabled=true;
    try {
      const response=await authorizedFetch('/api/admin/route/sharing',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled})});
      const result=await response.json();
      if(!response.ok)throw Error(result.error||'Could not update sharing.');
      await refresh();
    } catch(error) {tell(error.message);}
    finally {stop.disabled=false;}
  }
  start.addEventListener('click',()=>setSharing(true));
  stop.addEventListener('click',()=>setSharing(false));
  document.getElementById('adminLogin').addEventListener('submit',()=>setTimeout(()=>{if(reviewKey)refresh();},500));
})();
