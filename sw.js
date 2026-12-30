const BUILD = "10-213";
const CACHE = "safespend-v10-213-income-rollover-consistency";
const ASSETS = [
  "./credit.js?v=10-212",
  "./project-transfer.js?v=10-212",
  "./project-wallet.js?v=10-212",
  "./project-savings.js?v=10-211",
  "./wallet-accounts.js?v=10-212",
  "./aa.js?v=10-212",
  "./manifest.webmanifest",
  "./apple-touch-icon.png",
  "./icon-192.png",
  "./icon-512.png"
];
const ROOT = new URL("./", self.location.href);
const INDEX = new URL("./index.html", ROOT);
const isAppDocument = url => url.origin === ROOT.origin &&
  (url.pathname === ROOT.pathname || url.pathname === INDEX.pathname);
const explicitRefresh = url => url.searchParams.has("refresh");

self.addEventListener("install", event => {
  // Publish a complete version only after all its assets have been fetched.
  event.waitUntil((async()=>{
    const cache=await caches.open(CACHE);
    const fresh=new URL(INDEX.href);
    fresh.searchParams.set("refresh",BUILD+"-"+Date.now());
    const response=await fetch(fresh.href,{cache:"no-store"});
    if(!response.ok)throw new Error("App document download failed");
    const html=await response.clone().text();
    if(!html.includes('const build="'+BUILD+'";'))throw new Error("App deployment versions do not match");
    await cache.addAll(ASSETS.map(url=>new Request(url,{cache:"reload"})));
    await cache.put(INDEX.href,response.clone());
    await cache.put(ROOT.href,response);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key.startsWith("safespend-") && key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const navigation = request.mode === "navigate" && isAppDocument(url);
    const cached = await cache.match(request) ||
      (navigation ? await cache.match(INDEX.href) : undefined);
    let manualRefresh = navigation && explicitRefresh(url);
    if (!manualRefresh && request.referrer) {
      try {
        const referrer = new URL(request.referrer);
        manualRefresh = isAppDocument(referrer) && explicitRefresh(referrer);
      } catch (_) {}
    }
    // Installed app launches immediately from the versioned cache. The browser
    // checks the service-worker update independently; no document network wait.
    if (cached && !manualRefresh) return cached;
    try {
      const response = await fetch(request, manualRefresh ? {cache:"no-store"} : undefined);
      if (response.ok) {
        if(navigation&&manualRefresh){
          const html=await response.clone().text();
          // Cache only a document compatible with this worker's asset set.
          if(html.includes('const build="'+BUILD+'";')){
            await cache.put(INDEX.href,response.clone());
            await cache.put(ROOT.href,response.clone());
          }
        }
        return response;
      }
      return cached || response;
    } catch (error) {
      // Only a navigation can receive an HTML fallback.
      return cached || Response.error();
    }
  })());
});
