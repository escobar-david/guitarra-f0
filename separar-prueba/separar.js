// Página de la S8: elige una canción, la decodifica a 44,1 kHz, la manda al trabajador y arma los dos WAV.
// Mide el aparato, la bajada del modelo, cada trozo, la memoria y la velocidad (segundos de música por segundo).
// Si una separación se corta (el teléfono se queda sin memoria y recarga la página), lo dice al volver.
// Para medir sin tocar nada: ?audio=<url>&desde=0:00&hasta=3:00&motor=webgpu&modelo=<url>&ref=<wav de referencia>&auto=1
const MODELO = 'https://huggingface.co/kramp/htdemucs-6s-webgpu-onnx/resolve/main/htdemucs_6s.onnx';
const SR = 44100, MARCA = 's8-en-curso';
const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
const urlModelo = q.get('modelo') || MODELO;

const seg = (txt) => {
  const s = String(txt || '').trim(); if (!s) return null;
  const p = s.split(':').map(Number); if (p.some((x) => !Number.isFinite(x))) return null;
  return p.length === 2 ? p[0] * 60 + p[1] : p[0];
};
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const mb = (b) => (b / 1048576).toFixed(0) + ' MB';
const pico = { heap: 0 };
const medirHeap = () => { const m = performance.memory; if (m) pico.heap = Math.max(pico.heap, m.usedJSHeapSize); };

// --- El aparato
const aparato = { ua: navigator.userAgent, nucleos: navigator.hardwareConcurrency || null, memoriaGB: navigator.deviceMemory || null, aislado: self.crossOriginIsolated, webgpu: false, gpu: null };
async function revisarAparato() {
  try {
    // Con límite: en algunos aparatos pedir la tarjeta no responde nunca.
    const ad = navigator.gpu ? await Promise.race([navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }), new Promise((ok) => setTimeout(() => ok(null), 4000))]) : null;
    if (ad) {
      aparato.webgpu = true;
      const i = ad.info || {};
      aparato.gpu = [i.vendor, i.architecture, i.device, i.description].filter(Boolean).join(' · ') || 'sí';
      aparato.maxBuffer = ad.limits?.maxBufferSize || null;
      aparato.maxStorage = ad.limits?.maxStorageBufferBindingSize || null;
    }
  } catch { /* sin WebGPU */ }
  $('aparato').innerHTML = `
    <p><b>Tarjeta gráfica (WebGPU):</b> ${aparato.webgpu ? 'sí' : 'no'}${aparato.gpu && aparato.gpu !== 'sí' ? ` <span class="chico">(${aparato.gpu})</span>` : ''}</p>
    <p><b>Procesador:</b> ${aparato.nucleos || '?'} núcleos${aparato.memoriaGB ? ` · memoria ≈ ${aparato.memoriaGB} GB` : ''} · ${aparato.aislado ? 'con varios hilos' : 'un solo hilo'}</p>`;
  if (!aparato.webgpu) document.querySelector('input[value=webgpu]').disabled = true;
}

// --- ¿La última se cortó?
const cortada = JSON.parse(localStorage.getItem(MARCA) || 'null');
if (cortada) {
  $('cortada').hidden = false;
  $('cortada').textContent = `La última separación no terminó: iba en el trozo ${cortada.i ?? 0} de ${cortada.n ?? '?'} (${cortada.motor}, ${mmss(cortada.dur || 0)} de música). Lo más probable es que el aparato se haya quedado sin memoria.`;
  localStorage.removeItem(MARCA);
}

// --- Decodificar
async function decodificar(buf) {
  const ctx = new OfflineAudioContext(2, 1, SR);
  const ab = await ctx.decodeAudioData(buf);
  const izq = ab.getChannelData(0), der = ab.numberOfChannels > 1 ? ab.getChannelData(1) : izq;
  return { izq, der, dur: ab.duration };
}

function wav(partes, muestras) {
  const h = new DataView(new ArrayBuffer(44)), escribir = (o, s) => { for (let i = 0; i < s.length; i++) h.setUint8(o + i, s.charCodeAt(i)); };
  const datos = muestras * 4;
  escribir(0, 'RIFF'); h.setUint32(4, 36 + datos, true); escribir(8, 'WAVE'); escribir(12, 'fmt ');
  h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 2, true); h.setUint32(24, SR, true);
  h.setUint32(28, SR * 4, true); h.setUint16(32, 4, true); h.setUint16(34, 16, true); escribir(36, 'data'); h.setUint32(40, datos, true);
  return new Blob([h.buffer, ...partes], { type: 'audio/wav' });
}

// Parecido con una separación de referencia (la de Demucs en Python): señal sobre diferencia, en dB.
async function compararCon(url, guitarra) {
  const ref = await decodificar(await (await fetch(url)).arrayBuffer());
  const n = Math.min(ref.izq.length, guitarra.length / 2);
  let s = 0, d = 0;
  for (let k = 0; k < n; k++) {
    const a = ref.izq[k], b = guitarra[2 * k] / 32768, c = ref.der[k], e = guitarra[2 * k + 1] / 32768;
    s += a * a + c * c; d += (a - b) ** 2 + (c - e) ** 2;
  }
  return Math.round(10 * Math.log10(s / Math.max(d, 1e-12)) * 10) / 10;
}

async function separar(buf, nombre) {
  const motor = document.querySelector('input[name=motor]:checked').value;
  $('separar').disabled = true; $('avance').hidden = false; $('resultado').hidden = true; $('medidas').hidden = true;
  $('estado').textContent = 'Leyendo la canción…';
  const t0 = performance.now();
  let { izq, der, dur } = await decodificar(buf);
  medirHeap();
  const a = Math.max(0, seg($('desde').value) || 0), b = Math.min(dur, seg($('hasta').value) ?? dur);
  if (!(b > a)) { $('estado').textContent = 'Revisa «Desde» y «Hasta».'; $('separar').disabled = false; return; }
  izq = izq.slice(Math.round(a * SR), Math.round(b * SR)); der = der.slice(Math.round(a * SR), Math.round(b * SR));
  const tramo = izq.length / SR, msLeer = performance.now() - t0;
  const n = Math.max(1, Math.ceil(izq.length / (343980 - 85995)));
  localStorage.setItem(MARCA, JSON.stringify({ i: 0, n, motor, dur: tramo }));

  const hilos = aparato.aislado ? Math.max(1, Math.min(Number(q.get('hilos')) || 8, aparato.nucleos || 1)) : 1;
  const tr = new Worker(new URL('trabajador.js?v=mxtjkher', import.meta.url), { type: 'module' });
  const partesG = [], partesR = [];
  let muestras = 0;
  const fin = await new Promise((ok, mal) => {
    tr.onerror = (e) => mal(new Error(e.message || 'El trabajador falló'));
    tr.onmessage = ({ data: m }) => {
      medirHeap();
      if (m.tipo === 'modelo') {
        if (m.fase === 'bajando') { $('estado').textContent = `Bajando el modelo: ${mb(m.van)}${m.total ? ' de ' + mb(m.total) : ''}`; $('barra').value = m.total ? m.van / m.total : 0; }
        else if (m.fase === 'cache') $('estado').textContent = 'El modelo ya estaba guardado.';
        else if (m.fase === 'abriendo') { $('estado').textContent = 'Preparando el modelo…'; $('barra').removeAttribute('value'); }
      } else if (m.tipo === 'parte') {
        partesG.push(m.guitarra); partesR.push(m.resto); muestras += m.guitarra.byteLength / 4;
        localStorage.setItem(MARCA, JSON.stringify({ i: m.i + 1, n: m.n, motor, dur: tramo }));
        const hechos = m.i + 1, porTrozo = m.ms / 1000;
        $('barra').value = hechos / m.n;
        $('estado').textContent = `Separando: trozo ${hechos} de ${m.n}`;
        $('detalle').textContent = `${porTrozo.toFixed(1)} s por trozo de 7,8 s · faltan ~${Math.ceil((m.n - hechos) * porTrozo)} s`;
      } else if (m.tipo === 'nota') $('detalle').textContent = m.texto;
      else if (m.tipo === 'fin') ok(m);
      else if (m.tipo === 'error') mal(new Error(m.texto));
    };
    tr.postMessage({ izq, der, motor, urlModelo, hilos }, [izq.buffer, der.buffer]);
  }).catch((e) => ({ error: e.message }));
  tr.terminate();
  localStorage.removeItem(MARCA);

  const r = {
    prueba: 'S8 separar guitarra', fecha: new Date().toISOString(), archivo: nombre, motor, hilos,
    aparato, tramo: `${mmss(a)}–${mmss(b)} (${tramo.toFixed(1)} s)`,
  };
  if (fin.error) {
    r.error = fin.error;
    $('estado').textContent = 'No se pudo: ' + fin.error;
  } else {
    const ms = fin.msTrozos, orden = [...ms].sort((x, y) => x - y);
    const separar = ms.reduce((x, y) => x + y, 0) / 1000;
    Object.assign(r, {
      leerSeg: +(msLeer / 1000).toFixed(1), modeloSeg: +(fin.msBajar / 1000).toFixed(1), abrirSeg: +(fin.msAbrir / 1000).toFixed(1),
      trozos: ms.length, primerTrozoSeg: +(ms[0] / 1000).toFixed(2), trozoMedianoSeg: +(orden[orden.length >> 1] / 1000).toFixed(2),
      separarSeg: +separar.toFixed(1), vecesTiempoReal: +(tramo / separar).toFixed(2), cancionEnteraDe17MinSeg: Math.round(1025 / (tramo / separar)),
      picoMemoriaJS: pico.heap ? mb(pico.heap) : 'no la da el navegador',
    });
    const g = wav(partesG, muestras), rs = wav(partesR, muestras);
    $('aGuitarra').src = URL.createObjectURL(g); $('dGuitarra').href = $('aGuitarra').src;
    $('aResto').src = URL.createObjectURL(rs); $('dResto').href = $('aResto').src;
    $('resultado').hidden = false;
    $('estado').textContent = `Listo en ${Math.round((performance.now() - t0) / 1000)} s.`;
    $('detalle').textContent = '';
    $('barra').value = 1;
    if (q.get('ref')) {
      const todo = new Int16Array(muestras * 2); let p = 0;
      for (const x of partesG) { const v = new Int16Array(x); todo.set(v, p); p += v.length; }
      r.parecidoConPythonDb = await compararCon(q.get('ref'), todo);
    }
  }
  $('texto').textContent = JSON.stringify(r, null, 1);
  $('medidas').hidden = false;
  $('separar').disabled = false;
  window.__s8 = r;
}

for (const r of document.querySelectorAll('input[name=motor]')) r.addEventListener('change', () => { $('avisoGpu').hidden = r.value !== 'webgpu' || !r.checked; });
let elegido = null;
$('archivo').addEventListener('change', () => { elegido = $('archivo').files[0] || null; $('separar').disabled = !elegido; });
$('separar').addEventListener('click', async () => { if (elegido) await separar(await elegido.arrayBuffer(), elegido.name); });
$('copiar').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('texto').textContent); $('copiar').textContent = 'Copiado'; } catch { $('copiar').textContent = 'No se pudo: cópialo a mano'; }
  setTimeout(() => { $('copiar').textContent = 'Copiar lo medido'; }, 2000);
});

await revisarAparato();
if (q.get('desde')) $('desde').value = q.get('desde');
if (q.get('hasta')) $('hasta').value = q.get('hasta');
if (q.get('motor')) { const r = document.querySelector(`input[value=${q.get('motor')}]`); if (r && !r.disabled) r.checked = true; }
if (q.get('auto') && q.get('audio')) {
  const url = q.get('audio');
  await separar(await (await fetch(url)).arrayBuffer(), url.split('/').pop());
}
