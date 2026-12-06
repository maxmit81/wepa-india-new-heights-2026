self.addEventListener('push',event=>{
  let data={}; try {data=event.data?.json()||{};}catch{}
  const url=data.url||'/wepa-india-new-heights-2026/admin.html';
  event.waitUntil(self.registration.showNotification(data.title||'New upload to review',{
    body:data.body||'Tap to open the review desk.',icon:'admin-icon-192.png',tag:'review-'+url,data:{url}
  }));
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  const target=new URL(event.notification.data?.url||'admin.html',self.registration.scope).href;
  event.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(async windows=>{
    const existing=windows.find(w=>w.url===target);
    return existing ? existing.focus() : clients.openWindow(target);
  }));
});
