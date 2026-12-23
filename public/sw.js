// Service worker for one job: saving model files that the browser downloaded
// in the background (Background Fetch, in Chrome on Android and desktop), so
// the download keeps going with the screen off or the page closed. It has no
// fetch handler, so it never changes how the page itself loads.

const MODEL_CACHE_NAME = 'webllm/model';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// Save every file that arrived whole. Files that didn't are left for the page
// to download itself.
async function saveRecords(registration) {
  const cache = await caches.open(MODEL_CACHE_NAME);
  const records = await registration.matchAll();
  let saved = 0;
  for (const record of records) {
    let response;
    try {
      response = await record.responseReady;
    } catch {
      continue;
    }
    if (!response || !response.ok) continue;
    const blob = await response.blob();
    await cache.put(
      record.request.url,
      new Response(blob, {
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(blob.size),
        },
      })
    );
    saved++;
  }
  return saved;
}

async function tellPages(message) {
  const pages = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
  for (const page of pages) page.postMessage(message);
}

self.addEventListener('backgroundfetchsuccess', (event) => {
  event.waitUntil(
    (async () => {
      await saveRecords(event.registration);
      await tellPages({ type: 'model-download-saved', id: event.registration.id });
      await event.updateUI({ title: 'AI model downloaded. Open the page to start chatting.' });
    })()
  );
});

self.addEventListener('backgroundfetchfail', (event) => {
  event.waitUntil(
    (async () => {
      await saveRecords(event.registration);
      await tellPages({ type: 'model-download-saved', id: event.registration.id, failed: true });
      await event.updateUI({ title: 'The AI model download stopped. Open the page to finish it.' });
    })()
  );
});

// Tapping the download notification opens the chat.
self.addEventListener('backgroundfetchclick', (event) => {
  event.waitUntil(self.clients.openWindow(self.registration.scope));
});
