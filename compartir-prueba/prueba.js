// Página de la prueba S14. Lee en el aparato lo que llegó: texto, Word (.docx), PDF (con su posición) o imagen.
const CAJA = 'compartir-prueba-ultimo', $ = (id) => document.getElementById(id);
const nodo = (t, txt, cl) => { const n = document.createElement(t); if (txt != null) n.textContent = txt; if (cl) n.className = cl; return n; };
const kb = (n) => (n < 1024 ? n + ' bytes' : n < 1048576 ? Math.round(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB');

/* ¿Hay acordes escritos encima de la letra? Solo para saber si se conservaron los espacios. */
const ACORDE = /^\(?(?:[A-G]|Do|Re|Mi|Fa|Sol|La|Si)[#b♯♭]?(?:m|M|maj|min|dim|aug|sus|add|\d|\+|°|\/[A-G][#b]?|\/(?:Do|Re|Mi|Fa|Sol|La|Si)[#b]?)*\)?$/;
const esAcordes = (l) => { const w = l.trim().split(/\s+/); return !!w[0] && w.every((x) => ACORDE.test(x)); };
export function resumen(texto) {
  const l = texto.replace(/[\u200b\ufeff]/g, '').split(/\r?\n/), ac = l.filter(esAcordes);
  return { renglones: l.filter((x) => x.trim()).length, acordes: ac.length, corridos: ac.filter((x) => /^[ \u00a0\t]/.test(x)).length };
}

/* Word: un .docx es un zip con word/document.xml */
async function docx(buf) {
  const v = new DataView(buf), b = new Uint8Array(buf), dec = new TextDecoder();
  let e = b.length - 22; while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('no es un .docx');
  let p = v.getUint32(e + 16, true);
  for (let k = v.getUint16(e + 10, true); k > 0; k--) {
    const met = v.getUint16(p + 10, true), tam = v.getUint32(p + 20, true), nl = v.getUint16(p + 28, true), off = v.getUint32(p + 42, true);
    if (dec.decode(b.subarray(p + 46, p + 46 + nl)) === 'word/document.xml') {
      const ini = off + 30 + v.getUint16(off + 26, true) + v.getUint16(off + 28, true), z = b.slice(ini, ini + tam);
      const xml = met === 0 ? dec.decode(z) : await new Response(new Blob([z]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
      const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', d = new DOMParser().parseFromString(xml, 'application/xml');
      return [...d.getElementsByTagNameNS(W, 'p')].map((q) => [...q.getElementsByTagNameNS(W, '*')].map((x) => (x.localName === 't' ? x.textContent : x.localName === 'tab' && x.parentNode.localName === 'r' ? '\t' : x.localName === 'br' ? '\n' : '')).join('')).join('\n');
    }
    p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  throw new Error('no encontré el texto');
}

/* PDF: cada trozo trae su posición; se reparte en columnas para dejar el acorde sobre su sílaba */
async function pdf(buf) {
  const lib = await import('./pdf.min.mjs?v=my3lmnpu'); lib.GlobalWorkerOptions.workerSrc = './pdf.worker.min.mjs?v=my3lmnpu';
  const doc = await lib.getDocument({ data: buf, isEvalSupported: false }).promise, out = [];
  for (let n = 1; n <= Math.min(doc.numPages, 6); n++) {
    const it = (await (await doc.getPage(n)).getTextContent()).items.filter((x) => x.str && x.str.trim());
    if (!it.length) continue;
    const anchos = it.filter((x) => x.str.length > 3).map((x) => x.width / x.str.length).sort((a, b) => a - b), ch = anchos[anchos.length >> 1] || 6, x0 = Math.min(...it.map((x) => x.transform[4])), filas = [];
    for (const x of it.sort((a, b) => b.transform[5] - a.transform[5])) { const f = filas.find((q) => Math.abs(q.y - x.transform[5]) < 3); if (f) f.w.push(x); else filas.push({ y: x.transform[5], w: [x] }); }
    for (const f of filas) { let s = ''; for (const x of f.w.sort((a, b) => a.transform[4] - b.transform[4])) { const c = Math.round((x.transform[4] - x0) / ch); s = (c > s.length ? s.padEnd(c) : s) + x.str; } out.push(s); }
    out.push('');
  }
  return out.join('\n');
}

const NOMBRE = (a) => (/\.([a-z0-9]{1,8})$/i.exec(a.nombre || '') || [, ''])[1].toLowerCase();
async function leer(a, buf) {
  const ext = NOMBRE(a), b = new Uint8Array(buf), firma = String.fromCharCode(...b.subarray(0, 5));
  if (/^image\//.test(a.tipo)) return { que: 'una imagen', imagen: true };
  if (firma === '%PDF-') return { que: 'un PDF', texto: await pdf(buf.slice(0)) };
  if (ext === 'docx' || /wordprocessingml/.test(a.tipo)) return { que: 'un documento de Word', texto: await docx(buf) };
  if (/^gp|^gtp$/.test(ext)) return { que: 'un archivo de Guitar Pro' };
  if (/^text\//.test(a.tipo) || !b.subarray(0, 4000).includes(0)) return { que: 'texto', texto: new TextDecoder().decode(buf) };
  return { que: 'otro tipo de archivo' };
}

let informe = [];
async function mostrar(d, abrir) {
  const caja = $('llego'); caja.textContent = ''; informe = [];
  caja.append(nodo('h2', 'Esto llegó'));
  const parte = (titulo, texto) => {
    const c = nodo('div', null, 'caja'); c.append(nodo('p', titulo, 'bien'));
    const r = resumen(texto); const frase = r.acordes ? `Renglones: ${r.renglones}. Con acordes: ${r.acordes}; de esos, ${r.corridos} empiezan con espacios.` : `Renglones: ${r.renglones}. No veo renglones de acordes.`;
    c.append(nodo('p', frase), nodo('pre', texto.slice(0, 6000))); caja.append(c); return frase;
  };
  if (d.texto) informe.push('texto: ' + (/^\s*https?:\/\/\S+\s*$/.test(d.texto) ? 'solo una dirección' : parte('Texto', d.texto)));
  if (d.texto && /^\s*https?:\/\/\S+\s*$/.test(d.texto)) { const c = nodo('div', null, 'caja'); c.append(nodo('p', 'Llegó solo una dirección, no la canción', 'bien'), nodo('p', d.texto)); caja.append(c); }
  if (d.titulo || d.enlace) { const c = nodo('div', null, 'caja'); if (d.titulo) c.append(nodo('p', 'Título: ' + d.titulo)); if (d.enlace) c.append(nodo('p', 'Enlace: ' + d.enlace)); caja.append(c); informe.push((d.titulo ? 'con título ' : '') + (d.enlace ? 'con enlace' : '')); }
  for (const a of d.archivos) {
    const c = nodo('div', null, 'caja'); caja.append(c);
    let linea = `archivo .${NOMBRE(a) || '(sin extensión)'} · ${a.tipo || 'sin tipo'} · ${kb(a.peso)}`;
    try {
      if (a.falla) throw new Error(a.falla);
      const buf = await abrir(a), r = await leer(a, buf);
      c.append(nodo('p', `Llegó ${r.que}`, 'bien'), nodo('p', a.nombre), nodo('p', `${a.tipo || 'sin tipo'} · ${kb(a.peso)}`));
      if (r.imagen) { const i = nodo('img'); i.alt = ''; i.src = URL.createObjectURL(new Blob([buf], { type: a.tipo })); c.append(i); }
      if (r.texto != null) linea += ' · ' + parte('Lo que se lee de ' + a.nombre, r.texto);
      linea += ' · leído';
    } catch (x) { c.append(nodo('p', 'Llegó, pero no se pudo leer', 'bien'), nodo('p', a.nombre + ' · ' + (a.tipo || 'sin tipo')), nodo('p', String(x.message || x))); linea += ' · FALLA: ' + (x.message || x); }
    informe.push(linea);
  }
  if (!d.texto && !d.titulo && !d.enlace && !d.archivos.length) { caja.append(nodo('div', 'No llegó nada: ni texto ni archivos.', 'caja')); informe.push('vacío'); }
  const copiar = nodo('button', 'Copiar resultado'); copiar.onclick = async () => { await navigator.clipboard.writeText(`Prueba Compartir my3lmnpu (${d.por})\n` + informe.join('\n')); copiar.textContent = 'Copiado'; };
  const borrar = nodo('button', 'Borrar lo que llegó', 'otro'); borrar.onclick = async () => { await caches.delete(CAJA); history.replaceState(null, '', './'); caja.textContent = ''; };
  caja.append(copiar, borrar, nodo('p', '«Copiar resultado» no lleva la canción ni el nombre del archivo: solo tipos, tamaños y cuentas.'));
  document.body.dataset.listo = '1';
}

const inst = $('instalar'), instalada = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
if (!instalada && /Android/i.test(navigator.userAgent)) { inst.hidden = false; inst.append(nodo('p', 'Primero instálala', 'bien'), nodo('p', 'Toca el menú ⋮ de Chrome y elige «Agregar a la pantalla principal» y después «Instalar». Espera a que aparezca el ícono.')); }
// El prototipo viejo instalado abarca esta dirección: el enlace se abre dentro de él y ahí no se puede instalar
if (instalada && !/[?&](app|llego)=/.test(location.search)) {
  const b = nodo('button', 'Copiar la dirección'); b.onclick = async () => { await navigator.clipboard.writeText(location.origin + location.pathname); b.textContent = 'Copiada'; };
  inst.hidden = false; inst.append(nodo('p', 'Esto se abrió dentro de otra app', 'bien'), nodo('p', 'Copia la dirección, abre Chrome y pégala ahí para instalarla.'), b);
}
let pedir = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); if (!pedir) { const b = nodo('button', 'Instalar'); b.id = 'boton-instalar'; b.onclick = () => pedir.prompt(); inst.hidden = false; inst.append(b); } pedir = e; });
addEventListener('appinstalled', () => { inst.textContent = ''; inst.append(nodo('p', 'Instalada. Ya puedes compartirle cosas.', 'bien')); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((x) => { inst.hidden = false; inst.append(nodo('p', 'No se pudo preparar: ' + x)); });

$('elegir').onclick = () => $('archivos').click();
$('archivos').onchange = (e) => { const fs = [...e.target.files]; void mostrar({ por: 'elegir archivos', titulo: '', texto: '', enlace: '', archivos: fs.map((f, i) => ({ i, nombre: f.name, tipo: f.type, peso: f.size })) }, (a) => fs[a.i].arrayBuffer()); };

const falla = new URLSearchParams(location.search).get('falla');
if (falla) $('llego').append(nodo('div', 'Llegó algo, pero no se pudo recibir: ' + falla, 'caja'));
else if (new URLSearchParams(location.search).has('llego')) {
  const c = await caches.open(CAJA), r = await c.match('./datos');
  if (r) await mostrar(await r.json(), async (a) => (await c.match('./archivo-' + a.i)).arrayBuffer());
}
