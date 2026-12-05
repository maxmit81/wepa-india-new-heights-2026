(() => {
  const outbound=Date.parse('2026-12-07T09:00:00+05:30');
  const returning=Date.parse('2026-12-10T12:00:00+05:30');
  const office=[{name:'Office',detail:'Romell Tech Park',color:'blue'}, {name:'Bhandup',detail:'Pumping Station',color:'green'}, {name:'Rabale',detail:'Railway Station',color:'yellow'}, {name:'Athiva',detail:'Resort',color:'red'}];
  const $=id=>document.getElementById(id);
  const panel=$('routeTracker');
  if(!panel)return;
  function show(data){
    const phase=data.phase;
    if(phase==='countdown')return;
    $('countdownWrap').hidden=true;
    panel.hidden=false;
    const reverse=phase==='return'||phase==='ended';
    const finished=phase==='arrived'||phase==='ended';
    const points=reverse?[...office].reverse():office;
    $('routeDirection').textContent=reverse?'ATHIVA → OFFICE':'OFFICE → ATHIVA';
    $('routeTitle').textContent=({outbound:'Journey started ✦',arrived:'Arrived at Destination ✦',return:'Journey home ✦',ended:'Offsite Ended ✦'})[phase];
    $('routeSubtitle').textContent=phase==='arrived'?'Have a great Offsite 😊':phase==='ended'?'Have a great Day':'';
    $('routeStops').replaceChildren(...points.map((point,i)=>{
      const stop=document.createElement('div');
      stop.className='route-stop';
      const dot=document.createElement('i');dot.className='route-dot '+point.color;
      const name=document.createElement('strong');name.textContent=point.name;
      const detail=document.createElement('span');detail.textContent=point.detail;
      stop.append(dot,name,detail);
      return stop;
    }));
    const progress=finished?1:data.live?Math.max(0,Math.min(1,Number(data.progress)||0)):0;
    $('routeProgressLine').style.width=(progress*75)+'%';
    $('routeBus').style.left=(12.5+progress*75)+'%';
    $('routeInfoLabel').textContent=finished?'FINAL STOP':data.live?'NEXT STOP':'BUS LOCATION';
    $('routeInfoName').textContent=finished?(reverse?'Romell Tech Park':'Athiva Resort & Spa'):data.live?`${data.next.name} ${data.next.detail}`:'Waiting for bus location';
    $('routeEta').textContent=finished?'✓':data.live?`~${data.etaMinutes} min`:'—';
    $('routeEtaCaption').textContent=finished?'journey complete':data.live?'approx. arrival':'ETA once GPS is shared';
    $('routeFreshness').textContent=finished?'':data.live?`Bus GPS updated ${new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',hour:'numeric',minute:'2-digit'}).format(new Date(data.updatedAt))} IST · approximate travel time`:'Live tracking paused. The bus phone must keep location sharing open.';
    panel.querySelector('.route-track').setAttribute('aria-label',`Route from ${points[0].name} through ${points[1].name} and ${points[2].name} to ${points[3].name}; ${Math.round(progress*100)}% of the strip completed`);
  }
  async function refresh(){
    const now=Date.now();
    if(now<outbound)return;
    try{
      const res=await fetch((window.WEPA_API_BASE||'https://wepa-new-heights-api.maxmit81.workers.dev')+'/api/route',{cache:'no-store',signal:AbortSignal.timeout(8000)});
      if(!res.ok)throw Error('Route API unavailable');
      show(await res.json());
    }catch{
      // Never invent a bus location or an arrival. Only the scheduled phase is known offline.
      show({phase:now>=returning?'return':'outbound',live:false});
    }
  }
  refresh();setInterval(refresh,15000);
})();
