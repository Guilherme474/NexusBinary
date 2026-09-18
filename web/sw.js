importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey:'AIzaSyDH4y0fNtOOUaLHwIV7lhxuu2nH0Ig1ldc',
  authDomain:'nexus-binary.firebaseapp.com',
  projectId:'nexus-binary',
  storageBucket:'nexus-binary.firebasestorage.app',
  messagingSenderId:'1033962537197',
  appId:'1:1033962537197:web:4f7184c224017315d8cce4'
});
try{firebase.messaging()}catch(e){}

try{
  const messaging=firebase.messaging();
  messaging.onBackgroundMessage(payload=>{
    const d=payload?.data||{};
    const n=payload?.notification||{};
    const kind=String(d.kind||"").toUpperCase();
    const tag=String(d.tag||"nexus-current-operation");
    if(kind==="CLEAR"){
      self.registration.getNotifications({tag}).then(items=>items.forEach(x=>x.close()));
      return;
    }
    const title=String(n.title||d.title||"NEXUS");
    const body=String(n.body||d.body||"");
    self.registration.getNotifications({tag}).then(items=>{
      items.forEach(x=>x.close());
      return self.registration.showNotification(title,{body,tag,renotify:true,data:d});
    });
  });
}catch(e){}

const CACHE='nexus-web-v6.9.10';
const SHELL=['/','/index.html','/styles.css','/app.js','/web-shim.js','/firebase-config.js','/manifest.webmanifest','/icon.svg'];
self.addEventListener('install',event=>{self.skipWaiting();event.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).catch(()=>{}));});
self.addEventListener('activate',event=>{event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});
self.addEventListener('fetch',event=>{
  const req=event.request;
  const url=new URL(req.url);
  // O PWA apenas observa o Cloud. Abrir a interface nunca deve acordar/rearmar
  // os motores M1/M5; a autonomia e o watchdog pertencem exclusivamente ao servidor.
  if(req.method==='POST'&&url.origin===self.location.origin&&url.pathname==='/web-api/rescan'){
    event.respondWith(Promise.resolve(new Response(JSON.stringify({ok:true,cloudAutonomous:true}),{status:200,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}})));
    return;
  }
  if(/^\/(web-api|mobile-api|api)\//.test(url.pathname))return;
  if(req.method!=='GET')return;
  if(url.origin!==self.location.origin)return;
  if(req.mode==='navigate'){
    event.respondWith(fetch(req,{cache:'no-store'}).then(res=>{const copy=res.clone();caches.open(CACHE).then(c=>c.put('/index.html',copy));return res;}).catch(()=>caches.match('/index.html')));return;
  }
  event.respondWith(fetch(req,{cache:'no-store'}).then(res=>{if(res.ok){const copy=res.clone();caches.open(CACHE).then(c=>c.put(req,copy));}return res;}).catch(()=>caches.match(req)));
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(list=>{
    for(const c of list){if('focus'in c)return c.focus();}
    return clients.openWindow('/');
  }));
});
