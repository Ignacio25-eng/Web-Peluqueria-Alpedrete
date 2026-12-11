// Cache exclusivamente de recursos públicos de Equipo. Nunca respuestas de Supabase.
// El script de la página está en app.js (sin scripts en línea: la CSP no permite 'unsafe-inline').
// Al cambiar app.js, sube su ?v= en index.html y aquí (lo comprueba equipo/tests/check.cjs).
const CACHE='equipo-v10';
const PAGINA=['./','./index.html','./app.js?v=10','./manifest.webmanifest','./icono-180.png','./icono-192.png','./icono-512.png'];
const permitidas=new Set(PAGINA.map(p=>new URL(p,self.registration.scope).href));
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(PAGINA)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('equipo-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
 const req=e.request;
 if(req.method!=='GET'||!permitidas.has(req.url))return;
 e.respondWith((async()=>{
  const cache=await caches.open(CACHE);
  try{
   const r=await fetch(req);
   if(r.ok&&!r.redirected){try{await cache.put(req,r.clone());}catch{}}
   return r;
  }catch{
   const guardada=await cache.match(req);
   if(guardada)return guardada;
   if(req.mode==='navigate'){const pagina=await cache.match('./index.html');if(pagina)return pagina;}
   return Response.error();
  }
 })());
});
