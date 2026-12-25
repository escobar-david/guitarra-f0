// Prueba S14: recibe lo compartido (POST de Android), lo deja en este aparato y abre la página que lo muestra.
// No hay servidor: nada sale del teléfono. Solo se guarda lo último que llegó.
const CAJA = 'compartir-prueba-ultimo';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method === 'POST' && u.pathname.endsWith('/recibir')) e.respondWith(recibir(e.request));
});
async function recibir(req) {
  let falla = '';
  try {
    const f = await req.formData();
    await caches.delete(CAJA);
    const c = await caches.open(CAJA), archivos = [];
    let i = 0;
    for (const [campo, v] of f.entries()) if (v instanceof File) {
      const a = { campo, nombre: v.name, tipo: v.type, peso: v.size, i, falla: '' };
      try { await c.put('./archivo-' + i, new Response(await v.arrayBuffer(), { headers: { 'content-type': v.type || 'application/octet-stream' } })); } catch (x) { a.falla = String(x); }
      archivos.push(a); i++;
    }
    const dato = (k) => { const v = f.get(k); return typeof v === 'string' ? v : ''; };
    await c.put('./datos', new Response(JSON.stringify({ at: new Date().toISOString(), por: 'compartir', titulo: dato('titulo'), texto: dato('texto'), enlace: dato('enlace'), archivos })));
  } catch (x) { falla = String(x); }
  return Response.redirect('./?llego=1' + (falla ? '&falla=' + encodeURIComponent(falla) : ''), 303);
}
