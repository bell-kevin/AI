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
      let ok = true;
      try {
        await saveRecords(event.registration);
      } catch (err) {
        // For example, storage is full. The page falls back to its own download.
        console.warn('Could not save the downloaded model files', err);
        ok = false;
      }
      await tellPages({ type: 'model-download-saved', id: event.registration.id, failed: !ok });
      await event.updateUI({
        title: ok
          ? 'AI model downloaded. Open the page to start chatting.'
          : "The AI model downloaded but couldn't be saved. Open the page to try again.",
      });
    })()
  );
});

self.addEventListener('backgroundfetchfail', (event) => {
  event.waitUntil(
    (async () => {
      try {
        await saveRecords(event.registration);
      } catch (err) {
        console.warn('Could not save the downloaded model files', err);
      }
      await tellPages({ type: 'model-download-saved', id: event.registration.id, failed: true });
      await event.updateUI({ title: 'The AI model download stopped. Open the page to finish it.' });
    })()
  );
});

// Tapping the download notification opens the chat.
self.addEventListener('backgroundfetchclick', (event) => {
  event.waitUntil(self.clients.openWindow(self.registration.scope));
});
