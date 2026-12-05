(() => {
  const button=document.getElementById('enableAlerts');
  const status=document.getElementById('alertsStatus');
  button.addEventListener('click',async()=>{
    if(!reviewKey)return status.textContent='Open the review desk first.';
    if(!('serviceWorker' in navigator)||!('PushManager' in window)||!('Notification' in window))
      return status.textContent='This browser does not support push notifications. Use Chrome on Android.';
    button.disabled=true;
    try {
      const permission=await Notification.requestPermission();
      if(permission!=='granted')throw Error('Notifications were not allowed in Chrome.');
      const registration=await navigator.serviceWorker.register('review-sw.js',{scope:'./'});
      const keyResponse=await authorizedFetch('/api/admin/push/key');
      if(!keyResponse.ok)throw Error('Could not get the notification key.');
      const {publicKey}=await keyResponse.json();
      const raw=atob(publicKey.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-publicKey.length%4)%4));
      const key=Uint8Array.from(raw,c=>c.charCodeAt(0));
      const subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
      const response=await authorizedFetch('/api/admin/push/subscription',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(subscription)});
      if(!response.ok)throw Error('Could not save this phone for alerts.');
      status.textContent='Notifications enabled on this phone. You can close the page.';
    } catch(error) {status.textContent=error.message;}
    finally {button.disabled=false;}
  });
})();
