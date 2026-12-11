// Página de prueba: micrófono → AudioWorklet → Worker (los dos afinadores) → dos agujas.
const V = 'mxic4vyu';
const NOMBRES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const $ = (s) => document.querySelector(s);
const boton = $('#boton'), estado = $('#estado'), detalle = $('#detalle'), nivel = $('#nivel');
let sesion = null;

function panel(id) {
  const p = $(id);
  return { p, nota: p.querySelector('.nota'), cents: p.querySelector('.cents'), aguja: p.querySelector('.aguja'), hz: p.querySelector('.hz') };
}
const P = { nuevo: panel('#p-nuevo'), viejo: panel('#p-viejo') };

function pintar(v, m) {
  if (m == null || !isFinite(m)) { v.p.classList.add('vacio'); v.p.classList.remove('ok'); return; }
  const n = Math.round(m), c = (m - n) * 100, pc = ((n % 12) + 12) % 12;
  v.p.classList.remove('vacio'); v.p.classList.toggle('ok', Math.abs(c) <= 2);
  v.nota.innerHTML = NOMBRES[pc] + '<sub>' + (Math.floor(n / 12) - 1) + '</sub>';
  v.cents.textContent = (c >= 0 ? '+' : '−') + Math.abs(c).toFixed(1);
  const ancho = v.aguja.parentElement.clientWidth;
  v.aguja.style.transform = 'translateX(' + (Math.max(-50, Math.min(50, c)) / 100 * ancho).toFixed(1) + 'px)';
  v.hz.textContent = (440 * Math.pow(2, (m - 69) / 12)).toFixed(2) + ' Hz';
}

async function empezar() {
  estado.textContent = 'Pidiendo el micrófono…';
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 1 } } });
  const ctx = new AudioContext();
  await ctx.resume();
  await ctx.audioWorklet.addModule('worklet.js?v=' + V);
  const fuente = ctx.createMediaStreamSource(stream);
  const nodo = new AudioWorkletNode(ctx, 'tomar', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
  const mudo = ctx.createGain(); mudo.gain.value = 0;
  fuente.connect(nodo); nodo.connect(mudo); mudo.connect(ctx.destination);
  const worker = new Worker('worker.js?v=' + V, { type: 'module' });
  worker.onerror = (e) => { estado.innerHTML = '<span class="error">Falló el motor: ' + (e.message || 'error') + '</span>'; };
  const canal = new MessageChannel();
  worker.postMessage({ tipo: 'inicio', sr: ctx.sampleRate }, [canal.port2]);
  nodo.port.postMessage({ tipo: 'puerto' }, [canal.port1]);
  worker.onmessage = (e) => {
    const d = e.data;
    pintar(P.nuevo, d.nuevo); pintar(P.viejo, d.viejo);
    nivel.style.width = Math.max(0, Math.min(100, (d.nivel + 90) / 80 * 100)).toFixed(0) + '%';
    detalle.textContent = 'Señal ' + Math.round(d.nivel) + ' dB · puerta del nuevo ' + (d.puerta ? 'abierta' : 'cerrada') + ' · ' + d.ms.toFixed(2) + ' ms por lectura';
  };
  let bloqueo = null;
  try { bloqueo = await navigator.wakeLock.request('screen'); } catch (_) { /* sin bloqueo de pantalla: se sigue igual */ }
  sesion = { stream, ctx, worker, bloqueo };
  estado.textContent = 'Escuchando a ' + ctx.sampleRate + ' Hz. Pulsa una cuerda.';
  boton.textContent = 'Detener'; boton.classList.add('parar');
}

function detener() {
  const s = sesion; sesion = null;
  s.stream.getTracks().forEach((t) => t.stop());
  s.worker.terminate(); s.ctx.close();
  if (s.bloqueo) s.bloqueo.release().catch(() => {});
  pintar(P.nuevo, null); pintar(P.viejo, null);
  estado.textContent = 'Detenido. Toca «Empezar» para volver a escuchar.';
  boton.textContent = 'Empezar'; boton.classList.remove('parar');
}

boton.addEventListener('click', () => {
  if (sesion) { detener(); return; }
  boton.disabled = true;
  empezar().catch((e) => {
    estado.innerHTML = '<span class="error">No se pudo usar el micrófono: ' + (e && e.message ? e.message : e) + '</span>';
  }).finally(() => { boton.disabled = false; });
});

// Al volver a la página después de bloquear la pantalla, se vuelve a pedir que no se apague
document.addEventListener('visibilitychange', async () => {
  if (sesion && document.visibilityState === 'visible') {
    if (sesion.ctx.state !== 'running') sesion.ctx.resume();
    try { sesion.bloqueo = await navigator.wakeLock.request('screen'); } catch (_) {}
  }
});
