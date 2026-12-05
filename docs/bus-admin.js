(() => {
  const status=document.getElementById('busStatus');
  const start=document.getElementById('startBus'),stop=document.getElementById('stopBus');
  let watcher=null,wake=null,timer=null,lastSent=0,busy=false;
  const tell=message=>status.textContent=message;
  async function end(){
    if(watcher!=null)navigator.geolocation.clearWatch(watcher);
    if(timer!=null)clearInterval(timer);
    watcher=null;timer=null;stop.hidden=true;start.disabled=false;
    try{await wake?.release();}catch{}wake=null;
  }
  async function publish(position){
    if(busy||Date.now()-lastSent<8000)return;
    busy=true;lastSent=Date.now();
    try{
      const {latitude,longitude,accuracy,speed}=position.coords;
      const response=await authorizedFetch('/api/admin/route/location',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({latitude,longitude,accuracy,speed})});
      const result=await response.json();
      if(!response.ok)throw Error(result.error||'Could not update location');
      tell(result.phase==='arrived'||result.phase==='ended'?'Destination reached. The site switched automatically.':'Sharing bus location · last sent '+new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',hour:'numeric',minute:'2-digit',second:'2-digit'}).format(new Date())+' IST');
      if(result.phase==='arrived'||result.phase==='ended')end();
    }catch(error){tell(error.message+' · check the connection and keep this page open.');}
    finally{busy=false;}
  }
  async function begin(){
    if(!reviewKey){tell('Open the review desk with your key first.');return;}
    if(!navigator.geolocation){tell('This browser does not support GPS sharing.');return;}
    start.disabled=true;stop.hidden=false;
    tell('Waiting for a precise location fix…');
    try{wake=await navigator.wakeLock?.request('screen');}catch{}
    watcher=navigator.geolocation.watchPosition(publish,error=>tell('Location unavailable: '+error.message+'. Allow precise location and keep the page open.'),{enableHighAccuracy:true,maximumAge:0,timeout:20000});
    timer=setInterval(()=>navigator.geolocation.getCurrentPosition(publish,()=>{}, {enableHighAccuracy:true,maximumAge:0,timeout:20000}),20000);
  }
  start.addEventListener('click',begin);
  stop.addEventListener('click',()=>{end();tell('Sharing stopped. Visitors will see the feed as paused.');});
  document.addEventListener('visibilitychange',async()=>{
    if(document.visibilityState==='visible'&&watcher!=null&&(!wake||wake.released))try{wake=await navigator.wakeLock?.request('screen');}catch{}
  });
})();
