// Prueba S9: cada parte separada con su mezcla, sin loop (2026-12-20).
// La grabación y las dos pistas separadas van en UN solo nodo de Signalsmith Stretch (6 canales: grabación, instrumento y
// resto, en estéreo), así quedan alineadas muestra a muestra a cualquier velocidad. La mezcla es solo el volumen de cada
// par de canales: al cruzar el borde de una parte no se rearma nada, los volúmenes cambian en el reloj del audio
// (programados de antemano, así siguen con la pantalla apagada).
import SignalsmithStretch from './SignalsmithStretch.mjs?v=mxvd9qdp';

const $ = (s) => document.querySelector(s);
const PARAMS = new URLSearchParams(location.search);
const MEDIR = PARAMS.has('medir');
const VENTANA = 60;   // segundos de la canción que se cargan
const FUNDIDO = 0.06; // segundos de fundido en cada paso
const SUBIR_MAX = 8;  // como la app (nucleo/balance.ts)
const BLOQUE_MS = 240; // como la app (medios/reloj.ts)

/** Igual que ganancias() de app/src/nucleo/balance.ts. */
function ganancias(b) {
  const x = Math.min(1, Math.max(0, b));
  return x >= 0.5 ? { inst: 1, resto: 1 - (x - 0.5) * 2 } : { inst: x * 2, resto: 1 };
}
const MEZCLAS = [0, 0.25, 0.5, 0.8, 1];
function nombreMezcla(v) {
  const el = instrumento === 'bajo' ? 'el bajo' : 'la guitarra', El = instrumento === 'bajo' ? 'El bajo' : 'La guitarra';
  const sin = instrumento === 'bajo' ? 'Sin bajo' : 'Sin guitarra', solo = instrumento === 'bajo' ? 'Bajo solo' : 'Guitarra sola';
  if (v === 0.5) return 'Como en la grabación';
  if (v === 0) return sin;
  if (v === 1) return solo;
  const g = ganancias(v);
  return v > 0.5 ? `${El} entero · el resto al ${Math.round(g.resto * 100)} %` : `El resto entero · ${el} al ${Math.round(g.inst * 100)} %`;
}

let ctx = null, nodo = null, master, gO, gI, gR, escucha = null;
let sr = 48000, orig, inst, resto, largo = 0, desde = 0, instrumento = 'bajo', sintetico = true;
const partes = [{ a: 10, b: 25, v: 1, k: 1 }, { a: 25, b: 40, v: 0, k: 1 }];
let seco = false, pruebaPaso = false, vel = 1, sonando = false, pos = 0, latencia = 0.3;
let mapa = [];  // tramos { t, I, r }: desde el tiempo de salida t, la entrada I (s en la ventana) avanza a r
let pasos = []; // los tiempos de salida de los pasos programados (para medir)
let muestras = []; // con ?medir: [tiempo, rms, salto] de cada bloque de 128 que sale

const estadoTxt = (s) => { $('#estado').textContent = s; };
const mmss = (s) => { s = Math.max(0, s); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };

/* ---------- Cargar ---------- */
function asegurarCtx() {
  if (!ctx) { ctx = new AudioContext({ latencyHint: 'playback' }); sr = ctx.sampleRate; ctx.onstatechange = () => anotar('estado ' + ctx.state); }
  return ctx;
}
/** «3:57» o «237» → segundos. */
function segundos(txt) {
  const t = String(txt ?? '').trim().replace(',', '.');
  if (!t) return NaN;
  if (t.includes(':')) { const [m, ss] = t.split(':'); return Number(m) * 60 + Number(ss); }
  return Number(t);
}
/**
 * Un MP3 largo (Dogs dura 17 min) abierto entero ocupa cientos de MB: se recortan los bytes del tramo pedido, fragmento
 * por fragmento (como nucleo/mp3.ts de la app: el fragmento Xing/Info no cuenta). Devuelve los bytes y desde qué segundo
 * empiezan, o null si no es MP3.
 */
function tramoMp3(v, desdeS, hastaS) {
  let o = 0;
  if (v[0] === 0x49 && v[1] === 0x44 && v[2] === 0x33) o = 10 + (((v[6] & 0x7f) << 21) | ((v[7] & 0x7f) << 14) | ((v[8] & 0x7f) << 7) | (v[9] & 0x7f)) + (v[5] & 0x10 ? 10 : 0);
  const BR1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], BR2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  const SR = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
  let t = 0, ini = -1, fin = -1, tIni = 0, frames = 0, retraso = 0;
  while (o + 4 <= v.length) {
    if (v[o] !== 0xff || (v[o + 1] & 0xe0) !== 0xe0) { if (frames) break; o++; continue; }
    const ver = (v[o + 1] >> 3) & 3, capa = (v[o + 1] >> 1) & 3, bri = (v[o + 2] >> 4) & 15, sri = (v[o + 2] >> 2) & 3, pad = (v[o + 2] >> 1) & 1;
    if (ver === 1 || capa !== 1 || bri === 0 || bri === 15 || sri === 3) { if (frames) break; o++; continue; }
    const f = SR[ver][sri], br = (ver === 3 ? BR1 : BR2)[bri] * 1000, m = ver === 3 ? 1152 : 576;
    const largo = Math.floor(((ver === 3 ? 144 : 72) * br) / f) + pad;
    if (largo < 24) { o++; continue; }
    let info = false;
    if (!frames) {
      const cab = String.fromCharCode(...v.subarray(o + 4, Math.min(v.length, o + largo)));
      info = /Xing|Info|VBRI/.test(cab.slice(0, 44));
      // el retraso del codificador (cabecera LAME): el navegador lo quita al abrir la canción entera, no al abrir un trozo
      const i = cab.indexOf('LAME');
      if (info && i >= 0) { const j = o + 4 + i; retraso = (((v[j + 21] << 4) | (v[j + 22] >> 4)) + 529) / f; }
    }
    frames++;
    if (!info) {
      if (ini < 0 && t + m / f > desdeS) { ini = o; tIni = t; }
      t += m / f;
    }
    o += largo;
    if (t >= hastaS) { fin = o; break; }
  }
  if (ini < 0 || frames < 10) return null;
  return { datos: v.slice(ini, fin < 0 ? v.length : fin), desde: tIni - retraso };
}
/** Abre el tramo [desdeS − 1,5 s, desdeS + 60 s] (con MP3, solo esos bytes). corr: dónde cae desdeS dentro de lo abierto. */
async function abrirTramo(fuente, desdeS) {
  const buf = await leer(fuente);
  const tr = PARAMS.has('completo') ? null : tramoMp3(new Uint8Array(buf), Math.max(0, desdeS - 1.5), desdeS + VENTANA + 0.5);
  if (tr) {
    try { return { ab: await ctx.decodeAudioData(tr.datos.buffer), corr: desdeS - tr.desde }; } catch { /* sigue con la canción entera */ }
  }
  return { ab: await ctx.decodeAudioData(buf), corr: desdeS };
}
async function leer(f) { return f instanceof Blob ? await f.arrayBuffer() : await (await fetch(f)).arrayBuffer(); }
function cortar(ab, desdeS, n) {
  const i0 = Math.round(desdeS * sr), out = [];
  for (let c = 0; c < 2; c++) {
    const ch = ab.getChannelData(Math.min(c, ab.numberOfChannels - 1)), x = new Float32Array(n);
    x.set(ch.subarray(Math.min(ch.length, i0), Math.min(ch.length, i0 + n)));
    out.push(x);
  }
  return out;
}
/** Los graves con un filtro (Linkwitz-Riley de 24 dB a 150 Hz) y el resto como la resta: las dos suman la grabación exacta. */
async function separarGraves(o) {
  const n = o[0].length, off = new OfflineAudioContext(2, n, sr), b = off.createBuffer(2, n, sr);
  b.copyToChannel(o[0], 0); b.copyToChannel(o[1], 1);
  const src = off.createBufferSource(); src.buffer = b;
  let ult = src;
  for (let k = 0; k < 2; k++) { const f = off.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 150; f.Q.value = Math.SQRT1_2; ult.connect(f); ult = f; }
  ult.connect(off.destination); src.start();
  const r = await off.startRendering(), i = [r.getChannelData(0).slice(), r.getChannelData(1).slice()];
  const s = [0, 1].map((c) => { const x = new Float32Array(n); for (let k = 0; k < n; k++) x[k] = o[c][k] - i[c][k]; return x; });
  return { i, s };
}

async function cargar({ cancion, solo, sin, desdeS, inst: elInst }) {
  asegurarCtx();
  if (sonando) pausar();
  estadoTxt('Abriendo la canción…');
  const t0 = performance.now();
  const pedido = Math.max(0, desdeS || 0), o = await abrirTramo(cancion, pedido);
  const corr = Math.max(0, Math.min(o.corr, o.ab.duration - 5));
  desde = pedido - (o.corr - corr);
  largo = Math.min(VENTANA, o.ab.duration - corr);
  const n = Math.round(largo * sr);
  orig = cortar(o.ab, corr, n);
  if (solo && sin) {
    estadoTxt('Abriendo las pistas separadas…');
    const a = await abrirTramo(solo, desde), b = await abrirTramo(sin, desde);
    inst = cortar(a.ab, a.corr, n);
    resto = cortar(b.ab, b.corr, n);
    sintetico = false; instrumento = elInst || 'bajo';
  } else {
    estadoTxt('Separando los graves…');
    const r = await separarGraves(orig);
    inst = r.i; resto = r.s; sintetico = true; instrumento = 'bajo';
  }
  estadoTxt('Preparando el sonido…');
  await armarNodo();
  // partes de partida: dos seguidas en medio de lo cargado
  const m = Math.max(12, Math.min(largo - 12, largo / 2));
  partes[0].a = Math.max(1, Math.round(m - 12)); partes[0].b = Math.round(m); partes[0].v = 1;
  partes[1].a = Math.round(m); partes[1].b = Math.min(Math.floor(largo) - 1, Math.round(m + 12)); partes[1].v = 0;
  // o las del enlace (?p1=3:57-4:13&p2=4:13-4:30, en tiempo de la canción)
  for (const [k, clave] of [[0, 'p1'], [1, 'p2']]) {
    const [a, b] = (PARAMS.get(clave) || '').split('-').map(segundos);
    if (isFinite(a) && isFinite(b) && b > a) { partes[k].a = Math.max(0, Math.min(largo - 1, a - desde)); partes[k].b = Math.max(partes[k].a + 1, Math.min(largo, b - desde)); }
  }
  partes.forEach(igualar);
  pos = Math.max(0, partes[0].a - 5);
  mostrarPartes();
  const seg = ((performance.now() - t0) / 1000).toFixed(1);
  estadoTxt(`Listo en ${seg} s: ${Math.round(largo)} s desde el ${mmss(desde)}${sintetico ? ', con los graves separados por filtro' : ', con tus pistas separadas'}.`);
  $('#resto').classList.remove('oculto'); $('#abajo').classList.remove('oculto');
}

// El motor (para la prueba de la pantalla apagada): 'seis' = el estirador como en la app; 'liviano' = el estirador en su
// modo más barato; 'simple' = las tres pistas sin estirar (casi sin trabajo; fuera del 100 % el tono cambia).
let motor = 'preparada', fuentes = null, bufs = null, cadena = false;
/** Lo fijo: los volúmenes de la grabación, el instrumento y el resto, el general, la salida y la escucha. */
async function armarCadena() {
  if (cadena) return;
  cadena = true;
  master = ctx.createGain(); master.gain.value = 0;
  salida = ctx.createGain(); master.connect(salida); fijarPuente(puenteOn);
  [gO, gI, gR] = [1, 0, 0].map((v) => { const g = ctx.createGain(); g.gain.value = v; g.connect(master); return g; });
  await armarEscucha();
}
async function armarNodo() {
  await armarCadena();
  if (sonando) pausar();
  if (nodo) { try { nodo.schedule({ active: false }); nodo.disconnect(); } catch { /* nada */ } nodo = null; }
  pararFuentes(ctx.currentTime); bufs = null;
  if (motor === 'preparada') { latencia = 0; prepararPista(); return; }
  if (motor === 'simple') {
    bufs = [orig, inst, resto].map((p) => { const b = ctx.createBuffer(2, p[0].length, sr); b.copyToChannel(p[0], 0); b.copyToChannel(p[1], 1); return b; });
    latencia = 0;
    return;
  }
  nodo = await SignalsmithStretch(ctx, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [6] });
  await nodo.configure(motor === 'liviano' ? { blockMs: 0, preset: 'cheaper' } : { blockMs: BLOQUE_MS });
  latencia = Number(await nodo.latency()) || 0.3;
  await nodo.addBuffers([orig[0], orig[1], inst[0], inst[1], resto[0], resto[1]]);
  const sp = ctx.createChannelSplitter(6);
  nodo.connect(sp);
  [gO, gI, gR].forEach((g, k) => { const m = ctx.createChannelMerger(2); sp.connect(m, 2 * k, 0); sp.connect(m, 2 * k + 1, 1); m.connect(g); });
}
function pararFuentes(t) { fuentes?.forEach((f) => { try { f.stop(t); } catch { /* nada */ } }); fuentes = null; }
/* Mezcla preparada: el audio con la mezcla de cada parte ya puesta (y los fundidos en los bordes), en un WAV que toca un
   <audio> normal, como la grabación en la app hoy (que sigue con la pantalla apagada). Cambiar la mezcla = prepararlo otra vez. */
let pista = null, pistaUrl = '';
function vols(I, bs, F) {
  for (const B of bs) if (F > 0 && Math.abs(I - B) < F / 2) { const a = volumenes(B - 1e-4), d = volumenes(B + 1e-4), x = (I - (B - F / 2)) / F; return a.map((v, j) => v + (d[j] - v) * x); }
  return volumenes(I);
}
function prepararPista() {
  const t0 = performance.now(), n = orig[0].length, bs = bordes(), F = seco ? 0 : FUNDIDO, PASO = 32;
  const b = new ArrayBuffer(44 + 4 * n), v = new DataView(b), m = new Int16Array(b, 44);
  const txt = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  txt(0, 'RIFF'); v.setUint32(4, 36 + 4 * n, true); txt(8, 'WAVE'); txt(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, 2, true); v.setUint32(24, sr, true); v.setUint32(28, 4 * sr, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true);
  txt(36, 'data'); v.setUint32(40, 4 * n, true);
  for (let i0 = 0; i0 < n; i0 += PASO) {
    const [go, gi, gr] = vols((i0 + PASO / 2) / sr, bs, F);
    for (let i = i0; i < Math.min(n, i0 + PASO); i++) for (let c = 0; c < 2; c++) {
      const x = go * orig[c][i] + gi * inst[c][i] + gr * resto[c][i];
      m[2 * i + c] = Math.max(-32768, Math.min(32767, Math.round(x * 32767)));
    }
  }
  const t = pista && !pista.paused ? pista.currentTime : null;
  if (pistaUrl) URL.revokeObjectURL(pistaUrl);
  pistaUrl = URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
  if (!pista) {
    pista = new Audio(); pista.preservesPitch = true;
    pista.addEventListener('ended', () => { sonando = false; pos = 0; pintarBoton(); });
  }
  pista.src = pistaUrl; pista.defaultPlaybackRate = vel; pista.playbackRate = vel;
  if (t != null) { pista.currentTime = t; void pista.play().catch(() => {}); }
  ultimaPreparacion = Math.round(performance.now() - t0);
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: 'Prueba: cada parte con su mezcla' });
    navigator.mediaSession.setActionHandler('play', () => tocar());
    navigator.mediaSession.setActionHandler('pause', () => pausar());
  }
}
let ultimaPreparacion = 0;
function motorDesde(t0, I, r) {
  if (motor === 'preparada') { pista.currentTime = I; pista.playbackRate = r; void pista.play().catch(() => {}); return; }
  if (motor !== 'simple') { nodo.schedule({ active: true, output: t0, input: I, rate: r }); return; }
  pararFuentes(t0);
  fuentes = bufs.map((b, k) => { const f = ctx.createBufferSource(); f.buffer = b; f.playbackRate.value = r; f.connect([gO, gI, gR][k]); f.start(t0, I); return f; });
}
function motorVel(t1, I1, r) {
  if (motor === 'preparada') { pista.playbackRate = r; return; }
  if (motor !== 'simple') nodo.schedule({ active: true, output: t1, input: I1, rate: r });
  else fuentes?.forEach((f) => f.playbackRate.setValueAtTime(r, t1));
}
function motorParar(t) { if (motor === 'preparada') pista?.pause(); else if (motor !== 'simple') nodo?.schedule({ active: false, output: t }); else pararFuentes(t); }
const motorListo = () => (motor === 'preparada' ? !!pista : motor === 'simple' ? !!bufs : !!nodo);

/**
 * Lo que sale, en el hilo del audio: cada 0,25 s guarda el volumen (para ver después qué sonó con la pantalla apagada,
 * aunque la página no despierte); con ?medir, además, bloque por bloque el volumen y el salto más grande entre muestras.
 */
let moduloEscucha = null;
async function armarEscucha() {
  const codigo = `class E extends AudioWorkletProcessor {
    constructor() { super(); this.on = false; this.p = 0; this.s = 0; this.n = 0; this.t0 = -1; this.niv = [];
      this.port.onmessage = (e) => { if (e.data === 'dame') this.port.postMessage({ niveles: this.niv }); else this.on = e.data; }; }
    process(ins) {
      const x = ins[0];
      if (x && x.length) { const c = x[0]; let s = 0, d = 0, p = this.p;
        for (let i = 0; i < c.length; i++) { const v = c[i]; s += v * v; const dd = Math.abs(v - p); if (dd > d) d = dd; p = v; }
        this.p = p;
        if (this.t0 < 0) this.t0 = currentTime;
        this.s += s; this.n += c.length;
        if (currentTime - this.t0 >= 0.25) { this.niv.push([this.t0, Math.sqrt(this.s / this.n)]); if (this.niv.length > 4800) this.niv.shift(); this.s = 0; this.n = 0; this.t0 = currentTime; }
        if (this.on) this.port.postMessage([currentTime, Math.sqrt(s / c.length), d]); }
      return true;
    } }
  registerProcessor('escucha', E);`;
  moduloEscucha ??= ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([codigo], { type: 'text/javascript' })));
  await moduloEscucha;
  escucha = new AudioWorkletNode(ctx, 'escucha');
  const mudo = ctx.createGain(); mudo.gain.value = 0;
  master.connect(escucha); escucha.connect(mudo); mudo.connect(ctx.destination);
  escucha.port.onmessage = (e) => { if (e.data?.niveles) recibirNiveles?.(e.data.niveles); else muestras.push(e.data); };
}

/* ---------- La pantalla apagada ---------- */
// Puente: el sonido sale por un <audio> del navegador (MediaStream) en vez de directo; así Chrome lo trata como música
// que suena y no la detiene con la pantalla apagada (la app hoy suena por un <audio>, y por eso sigue).
let salida = null, puenteOn = false, puenteDest = null, puenteAudio = null, recibirNiveles = null;
function fijarPuente(on) {
  puenteOn = on;
  if (!salida) return;
  salida.disconnect();
  if (on) {
    puenteDest ??= ctx.createMediaStreamDestination();
    puenteAudio ??= Object.assign(new Audio(), { srcObject: puenteDest.stream });
    salida.connect(puenteDest);
    void puenteAudio.play().catch(() => {});
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: 'Prueba: cada parte con su mezcla' });
      navigator.mediaSession.setActionHandler('play', () => tocar());
      navigator.mediaSession.setActionHandler('pause', () => pausar());
    }
  } else {
    salida.connect(ctx.destination);
    puenteAudio?.pause();
  }
}
// Despierto: un <audio> con un archivo de casi silencio (10 s, en bucle) sonando por el reproductor normal del navegador,
// el mismo camino que usa hoy la app para la grabación (que sí sigue con la pantalla apagada).
let despiertoOn = false, despierto = null;
function wavCasiSilencio(seg = 10, f = 8000) {
  const n = seg * f, b = new ArrayBuffer(44 + 2 * n), v = new DataView(b);
  const txt = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  txt(0, 'RIFF'); v.setUint32(4, 36 + 2 * n, true); txt(8, 'WAVE'); txt(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, 1, true); v.setUint32(24, f, true); v.setUint32(28, 2 * f, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  txt(36, 'data'); v.setUint32(40, 2 * n, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + 2 * i, (i & 1) ? 1 : -1, true); // ±1 de 32768: no se oye, pero no es cero
  return new Blob([b], { type: 'audio/wav' });
}
function fijarDespierto(on) {
  despiertoOn = on;
  if (on) {
    despierto ??= Object.assign(new Audio(URL.createObjectURL(wavCasiSilencio())), { loop: true });
    if (sonando) void despierto.play().catch(() => {});
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: 'Prueba: cada parte con su mezcla' });
      navigator.mediaSession.setActionHandler('play', () => tocar());
      navigator.mediaSession.setActionHandler('pause', () => pausar());
    }
  } else despierto?.pause();
}
const NOMBRE_MOTOR = { preparada: 'mezcla preparada', seis: 'estirador (como en la app)', liviano: 'estirador liviano', simple: 'sin estirar' };
const registro = [];
function anotar(que) {
  const st = ctx?.playbackStats;
  registro.push({ reloj: performance.now(), audio: ctx ? ctx.currentTime : 0, estado: ctx?.state, que, pos: ctx && sonando ? posEn(ctx.currentTime) : pos, sonando,
    cortes: st?.underrunEvents, cortesS: st?.underrunDuration });
  if (registro.length > 2000) registro.shift();
}
setInterval(() => anotar('tic'), 1000);
document.addEventListener('visibilitychange', () => { anotar(document.hidden ? 'oculta' : 'visible'); if (!document.hidden) void mostrarApagada(); });
async function mostrarApagada() {
  const j = registro.findLastIndex((x) => x.que === 'visible'), i = registro.findLastIndex((x, k) => k < j && x.que === 'oculta');
  if (i < 0 || j < 0 || !escucha) return;
  const a = registro[i], b = registro[j];
  if (!a.sonando) return;
  const niveles = await new Promise((ok) => { recibirNiveles = ok; escucha.port.postMessage('dame'); setTimeout(() => ok([]), 1500); });
  const real = (b.reloj - a.reloj) / 1000, audio = b.audio - a.audio;
  const tics = registro.filter((x, k) => k > i && k < j && x.que === 'tic').length;
  const estados = registro.filter((x, k) => k > i && k < j && x.que.startsWith('estado')).map((x) => `a los ${Math.round((x.reloj - a.reloj) / 1000)} s quedó «${x.estado}»`);
  const lineas = [
    `Pantalla apagada ${Math.round(real)} s; motor: ${NOMBRE_MOTOR[motor]}; ${puenteOn ? 'con' : 'sin'} el reproductor del teléfono; ${despiertoOn ? 'con' : 'sin'} el audio en silencio.`,
    `Partes: ${partes.map((p, k) => `${k + 1} «${nombreMezcla(p.v)}»`).join(', ')}.`,
    a.cortes != null && b.cortes != null ? `Chrome contó ${b.cortes - a.cortes} cortes del sonido (${((b.cortesS ?? 0) - (a.cortesS ?? 0)).toFixed(1)} s sin sonar en total).` : 'Este teléfono no dice cuántos cortes hubo.',
    audio < real - 2 ? `El reloj del audio avanzó solo ${Math.round(audio)} s: el sonido se detuvo.` : `El reloj del audio avanzó ${Math.round(audio)} s: el sonido siguió.`,
    `La música iba en ${mmss(desde + a.pos)}; al volver, en ${mmss(desde + b.pos)}.`,
    estados.length ? estados.join('; ') + '.' : 'El sonido no cambió de estado.',
    `La página despertó ${tics} veces mientras (no hace falta: los pasos están programados en el audio).`,
  ];
  $('#apagadaTxt').textContent = lineas.join('\n');
  $('#apagada').classList.remove('oculto');
  dibujarNiveles(niveles, a.audio - 3, b.audio + 1);
  $('#apagada').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
/** El volumen que salió (dB) entre t0 y t1, con los pasos (rayas) y cuándo se apagó y prendió la pantalla (bordes). */
function dibujarNiveles(niv, t0, t1) {
  const cv = $('#apagadaGraf'), dpr = devicePixelRatio || 1, W = cv.clientWidth, H = 140;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d'); g.scale(dpr, dpr); g.clearRect(0, 0, W, H);
  const X = (t) => ((t - t0) / Math.max(1, t1 - t0)) * W, Y = (db) => H - 14 - ((Math.max(-60, Math.min(0, db)) + 60) / 60) * (H - 24);
  g.fillStyle = 'rgba(255,255,255,.06)'; g.fillRect(X(t0 + 3), 0, X(t1 - 1) - X(t0 + 3), H);
  g.strokeStyle = '#e0a050'; g.lineWidth = 2;
  for (const T of pasos) if (T > t0 && T < t1) { g.beginPath(); g.moveTo(X(T), 0); g.lineTo(X(T), H); g.stroke(); }
  g.strokeStyle = '#3cc8b4'; g.lineWidth = 1.5; g.beginPath();
  let hay = false;
  for (const [t, r] of niv) if (t >= t0 && t <= t1) { const x = X(t), y = Y(20 * Math.log10(Math.max(1e-6, r))); if (!hay) { g.moveTo(x, y); hay = true; } else g.lineTo(x, y); }
  g.stroke();
  g.fillStyle = '#a9b0b8'; g.font = '12px system-ui';
  g.fillText(motor === 'preparada' ? 'con la mezcla preparada, este gráfico no aplica (suena por el reproductor)' : hay ? 'volumen que salió · rayas: pasos · zona clara: pantalla apagada' : 'el audio no dejó nada guardado en ese rato (estaba detenido)', 6, H - 2);
}

/* ---------- La mezcla ---------- */
/** Como mezclarWav(igualar) de la app: el punto más fuerte de la parte queda como en la grabación (hasta 8 veces). */
function igualar(p) {
  if (!orig || p.v === 0.5) { p.k = 1; return; }
  const g = ganancias(p.v), a = Math.max(0, Math.floor(p.a * sr)), b = Math.min(orig[0].length, Math.ceil(p.b * sr));
  let po = 0, pm = 0;
  for (let c = 0; c < 2; c++) {
    const O = orig[c], I = inst[c], R = resto[c];
    for (let n = a; n < b; n++) { const x = Math.abs(O[n]); if (x > po) po = x; const y = Math.abs(g.inst * I[n] + g.resto * R[n]); if (y > pm) pm = y; }
  }
  p.k = pm > 1e-6 ? Math.min(SUBIR_MAX, Math.max(1, po / pm)) : 1;
}
const parteEn = (I) => partes.findIndex((x) => I >= x.a && I < x.b);
/** Los volúmenes de la grabación, el instrumento y el resto para una posición. */
function volumenes(I) {
  const p = partes[parteEn(I)];
  if (!p || (p.v === 0.5 && !pruebaPaso)) return [1, 0, 0];
  if (p.v === 0.5) return [0, 1, 1];
  const g = ganancias(p.v);
  return [0, g.inst * p.k, g.resto * p.k];
}
const bordes = () => [...new Set(partes.flatMap((p) => [p.a, p.b]))].filter((x) => x > 0 && x < largo).sort((x, y) => x - y);

/* ---------- El reloj ---------- */
function posEn(T) {
  if (motor === 'preparada' && pista) return sonando ? pista.currentTime : pos;
  let m = null;
  for (const x of mapa) if (x.t <= T) m = x;
  m ??= mapa[0];
  if (!m) return pos;
  return Math.min(largo, m.I + Math.max(0, T - m.t) * m.r);
}
/** El primer tiempo de salida ≥ desdeT en que suena la entrada I. */
function salidaDe(I, desdeT) {
  for (let k = 0; k < mapa.length; k++) {
    const m = mapa[k], fin = mapa[k + 1]?.t ?? Infinity;
    if (I < m.I) continue;
    const T = m.t + (I - m.I) / m.r;
    if (T >= desdeT && T < fin) return T;
  }
  return null;
}
function sostener(q, t) { if (q.cancelAndHoldAtTime) q.cancelAndHoldAtTime(t); else { q.cancelScheduledValues(t); q.setValueAtTime(q.value, t); } }

/** Programa los volúmenes desde desdeT: el de ese momento (de golpe o en `rampa` s) y todos los pasos que vienen. */
function programar(desdeT, rampa = 0) {
  const qs = [gO.gain, gI.gain, gR.gain];
  qs.forEach((q) => sostener(q, desdeT));
  const I0 = posEn(desdeT), v0 = volumenes(I0), t1 = desdeT + rampa;
  qs.forEach((q, j) => (rampa ? q.linearRampToValueAtTime(v0[j], t1) : q.setValueAtTime(v0[j], t1)));
  pasos = [];
  for (const B of bordes()) {
    if (B <= I0 + 1e-6) continue;
    const T = salidaDe(B, t1 + 0.002);
    if (T == null) continue;
    const antes = volumenes(B - 1e-4), despues = volumenes(B + 1e-4);
    if (antes.every((v, j) => Math.abs(v - despues[j]) < 1e-6)) continue;
    pasos.push(T);
    qs.forEach((q, j) => {
      if (seco) q.setValueAtTime(despues[j], T);
      else { q.setValueAtTime(antes[j], Math.max(t1 + 0.001, T - FUNDIDO / 2)); q.linearRampToValueAtTime(despues[j], T + FUNDIDO / 2); }
    });
  }
}

function tocar(desdeI = pos) {
  if (!motorListo()) return;
  void ctx.resume();
  if (puenteOn) void puenteAudio?.play().catch(() => {});
  if (despiertoOn) void despierto?.play().catch(() => {});
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
  const now = ctx.currentTime, t0 = now + latencia + 0.05;
  pos = Math.max(0, Math.min(largo - 0.5, desdeI));
  mapa = [{ t: t0, I: pos, r: vel }];
  motorDesde(t0, pos, vel);
  const q = master.gain;
  sostener(q, now); q.linearRampToValueAtTime(0, now + 0.015); q.setValueAtTime(0, t0); q.linearRampToValueAtTime(1, t0 + 0.015);
  programar(t0);
  sonando = true; pintarBoton();
}
function pausar() {
  if (!sonando) return;
  const now = ctx.currentTime;
  pos = posEn(now);
  sostener(master.gain, now); master.gain.linearRampToValueAtTime(0, now + 0.02);
  motorParar(now + 0.03);
  despierto?.pause();
  sonando = false; pintarBoton();
}
function irA(I) { if (sonando) tocar(I); else pos = Math.max(0, Math.min(largo - 0.5, I)); }
function fijarVelocidad(r) {
  if (sonando) {
    const now = ctx.currentTime, t1 = now + latencia + 0.05, I1 = posEn(t1);
    mapa = mapa.filter((m, k) => m.t <= t1 && (mapa[k + 1]?.t ?? Infinity) > now - 1);
    mapa.push({ t: t1, I: I1, r });
    motorVel(t1, I1, r);
    vel = r;
    programar(now);
  } else vel = r;
  document.querySelectorAll('#vels button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.v) === r)));
}
/** Cambiar la mezcla, un borde o la forma del paso: desde ya, en 40 ms. */
function reprogramar() {
  if (motor === 'preparada') { if (pista) prepararPista(); return; }
  if (sonando) programar(ctx.currentTime + 0.005, 0.04);
}

/* ---------- La pantalla ---------- */
function pintarBoton() { const b = $('#tocar'); b.textContent = sonando ? '⏸' : '▶'; b.setAttribute('aria-label', sonando ? 'Pausa' : 'Tocar'); }
function mostrarPartes() {
  partes.forEach((p, k) => {
    $(`#a${k + 1}`).value = mmss(desde + p.a); $(`#b${k + 1}`).value = mmss(desde + p.b);
    const s = $(`#v${k + 1}`); s.innerHTML = '';
    for (const v of MEZCLAS) { const o = document.createElement('option'); o.value = v; o.textContent = nombreMezcla(v); if (v === p.v) o.selected = true; s.append(o); }
  });
  const barra = $('#barra'); barra.innerHTML = '';
  partes.forEach((p, k) => {
    const d = document.createElement('div'); d.className = 'bp';
    d.style.left = `${(p.a / largo) * 100}%`; d.style.width = `${((p.b - p.a) / largo) * 100}%`; d.style.background = k ? 'var(--p2)' : 'var(--p1)';
    d.innerHTML = `<span>${k + 1}</span>`; barra.append(d);
  });
  const cab = document.createElement('div'); cab.className = 'cab'; cab.id = 'cab'; barra.append(cab);
  $('#tIni').textContent = mmss(desde); $('#tFin').textContent = mmss(desde + largo);
}
function cuadro() {
  if (orig && largo) {
    const I = sonando ? posEn(ctx.currentTime) : pos;
    if (sonando && I >= largo - 0.06) { pausar(); pos = 0; }
    const k = parteEn(I), cab = $('#cab');
    if (cab) cab.style.left = `${(I / largo) * 100}%`;
    $('#tAct').textContent = mmss(desde + I);
    const que = k < 0 ? 'Fuera de las partes' : `Parte ${k + 1}`, mez = k < 0 ? 'la grabación' : nombreMezcla(partes[k].v);
    $('#ahora').innerHTML = `${que}<small>${mez}</small>`;
    $('#ahoraCorto').textContent = `${que} · ${mez}`;
    $('#tCorto').textContent = `${mmss(desde + I)} · ${Math.round(vel * 100)} %`;
  }
  requestAnimationFrame(cuadro);
}

/* ---------- Cuánto trabaja ---------- */
async function medirCon(canales, segs = 12, rate = 0.75) {
  const off = new OfflineAudioContext(2, Math.round(segs * sr), sr);
  const n = await Promise.race([
    SignalsmithStretch(off, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [canales] }),
    new Promise((_, no) => setTimeout(() => no(new Error('no respondió')), 10000)),
  ]);
  await n.configure({ blockMs: BLOQUE_MS });
  const m = Math.min(orig[0].length, Math.round((segs * rate + 2) * sr));
  const todas = [orig[0], orig[1], inst[0], inst[1], resto[0], resto[1]].slice(0, canales).map((x) => x.slice(0, m));
  await n.addBuffers(todas);
  n.schedule({ active: true, output: 0, input: 0, rate });
  n.connect(off.destination);
  const t = performance.now();
  const r = await off.startRendering();
  const dt = (performance.now() - t) / 1000;
  let pico = 0; const c = r.getChannelData(0); for (let i = 0; i < c.length; i += 7) pico = Math.max(pico, Math.abs(c[i]));
  return { veces: segs / dt, dt, suena: pico > 1e-4 };
}
async function medirProcesador() {
  const out = $('#medidas'); out.textContent = 'Midiendo…';
  try {
    const dos = await medirCon(2), seis = await medirCon(6);
    if (!dos.suena || !seis.suena) throw new Error('la medida salió en silencio');
    const carga = (v) => Math.round(100 / v);
    const txt = `Solo la grabación: ${dos.veces.toFixed(1)} veces más rápido que en vivo (≈ ${carga(dos.veces)} % del procesador).\n`
      + `Las tres pistas: ${seis.veces.toFixed(1)} veces más rápido que en vivo (≈ ${carga(seis.veces)} % del procesador).\n`
      + (seis.veces >= 4 ? 'Sobra margen.' : seis.veces >= 2 ? 'Alcanza, con poco margen.' : 'Justo: podría cortarse.');
    out.textContent = txt;
    return { dos: dos.veces, seis: seis.veces };
  } catch (e) { out.textContent = 'No se pudo medir: ' + e.message; return null; }
}

/* ---------- Medir los pasos (?medir) ---------- */
/** La resta: estira las 6 pistas y compara la grabación con instrumento + resto. Si da casi cero, el paso no se oye. */
async function medirResta(rate = 0.75, segs = 10) {
  const off = new OfflineAudioContext(6, Math.round(segs * sr), sr);
  const n = await SignalsmithStretch(off, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [6] });
  await n.configure({ blockMs: BLOQUE_MS });
  const m = Math.min(orig[0].length, Math.round((segs * rate + 2) * sr));
  await n.addBuffers([orig[0], orig[1], inst[0], inst[1], resto[0], resto[1]].map((x) => x.slice(0, m)));
  n.schedule({ active: true, output: 0, input: 0, rate });
  off.destination.channelCount = 6; off.destination.channelCountMode = 'explicit'; off.destination.channelInterpretation = 'discrete';
  n.connect(off.destination);
  const r = await off.startRendering();
  let se = 0, sd = 0;
  for (let c = 0; c < 2; c++) {
    const o = r.getChannelData(c), i = r.getChannelData(2 + c), s = r.getChannelData(4 + c);
    for (let k = Math.round(sr); k < o.length; k++) { se += o[k] * o[k]; const d = o[k] - i[k] - s[k]; sd += d * d; }
  }
  // y lo mismo antes de estirar (lo que ya traen las pistas)
  let se0 = 0, sd0 = 0;
  for (let c = 0; c < 2; c++) for (let k = 0; k < m; k++) { const o = orig[c][k]; se0 += o * o; const d = o - inst[c][k] - resto[c][k]; sd0 += d * d; }
  const db = (a, b) => Math.round(10 * Math.log10(Math.max(1e-12, a) / Math.max(1e-12, b)) * 10) / 10;
  return { estiradoDb: db(sd, se), antesDb: db(sd0, se0) };
}
function analizar() {
  const db = (x) => 20 * Math.log10(Math.max(1e-9, x));
  const mediana = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
  const pct = (a, q) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * q))] : 0; };
  // la misma cuenta en un momento cualquiera (sin paso), para saber cuánto da la música sola
  const medida = (T) => {
    const cerca = muestras.filter((m) => Math.abs(m[0] - T) < 0.04), lejos = muestras.filter((m) => Math.abs(m[0] - T) >= 0.06 && Math.abs(m[0] - T) < 0.8);
    if (!cerca.length || !lejos.length) return null;
    return {
      caidaDb: db(Math.min(...cerca.map((m) => m[1]))) - db(mediana(lejos.map((m) => m[1]))),
      salto: Math.max(...cerca.map((m) => m[2])) / Math.max(1e-6, pct(lejos.map((m) => m[2]), 0.95)),
    };
  };
  const r1 = (x) => Math.round(x * 10) / 10, r2 = (x) => Math.round(x * 100) / 100;
  const t0 = muestras[0]?.[0] ?? 0, t1 = muestras.at(-1)?.[0] ?? 0;
  const control = [];
  for (let T = t0 + 1; T < t1 - 1; T += 0.37) if (pasos.every((p) => Math.abs(p - T) > 1)) { const m = medida(T); if (m) control.push(m); }
  const ctl = { caidaDb: r1(mediana(control.map((m) => m.caidaDb))), peorCaidaDb: r1(pct(control.map((m) => m.caidaDb), 0.1)), salto: r2(pct(control.map((m) => m.salto), 0.9)), n: control.length };
  return { control: ctl, pasos: pasos.map((T) => { const m = medida(T); return m ? { T: Math.round(T * 1000) / 1000, caidaDb: r1(m.caidaDb), salto: r2(m.salto) } : { T, sinDatos: true }; }) };
}

/* ---------- Controles ---------- */
const archivo = () => $('#cancion').files[0];
$('#cancion').addEventListener('change', () => { $('#cargar').disabled = !archivo(); });
$('#cargar').addEventListener('click', async () => {
  $('#cargar').disabled = true;
  try { await cargar({ cancion: archivo(), solo: $('#solo').files[0], sin: $('#sin').files[0], desdeS: segundos($('#desde').value) || 0, inst: $('#inst').value }); }
  catch (e) { estadoTxt('No se pudo abrir: ' + (e?.message || e)); }
  $('#cargar').disabled = !archivo();
});
for (const k of [1, 2]) {
  const p = partes[k - 1];
  $(`#v${k}`).addEventListener('change', (e) => { p.v = Number(e.target.value); igualar(p); reprogramar(); });
  for (const lado of ['a', 'b']) $(`#${lado}${k}`).addEventListener('change', (e) => {
    const v = segundos(e.target.value) - desde; if (!isFinite(v)) return;
    p[lado] = Math.max(0, Math.min(largo, v)); if (p.b < p.a + 1) p.b = Math.min(largo, p.a + 1);
    igualar(p); mostrarPartes(); reprogramar();
  });
}
$('#tocar').addEventListener('click', () => (sonando ? pausar() : tocar()));
$('#antes1').addEventListener('click', () => { pos = Math.max(0, partes[0].a - 5); tocar(pos); });
$('#antes2').addEventListener('click', () => { pos = Math.max(0, partes[1].a - 5); tocar(pos); });
for (const v of [0.5, 0.75, 0.9, 1]) {
  const b = document.createElement('button'); b.type = 'button'; b.dataset.v = v; b.textContent = `${Math.round(v * 100)} %`;
  b.setAttribute('aria-pressed', String(v === vel)); b.addEventListener('click', () => fijarVelocidad(v)); $('#vels').append(b);
}
const fijarSeco = (s) => { seco = s; $('#seco').setAttribute('aria-pressed', String(s)); $('#fundido').setAttribute('aria-pressed', String(!s)); reprogramar(); };
$('#fundido').addEventListener('click', () => fijarSeco(false));
$('#seco').addEventListener('click', () => fijarSeco(true));
$('#pruebaPaso').addEventListener('change', (e) => { pruebaPaso = e.target.checked; reprogramar(); });
$('#medir').addEventListener('click', () => void medirProcesador());
$('#puente').addEventListener('change', (e) => fijarPuente(e.target.checked));
$('#despierto').addEventListener('change', (e) => fijarDespierto(e.target.checked));
$('#motor').addEventListener('change', async (e) => {
  pausar(); motor = e.target.value; e.target.disabled = true;
  try { await armarNodo(); } finally { e.target.disabled = false; }
});
$('#barra').addEventListener('pointerdown', (e) => { if (!largo) return; const r = e.currentTarget.getBoundingClientRect(); irA(((e.clientX - r.left) / r.width) * largo); });
if (MEDIR) $('#soloMedir').classList.remove('oculto');
if (PARAMS.get('desde')) $('#desde').value = PARAMS.get('desde');
requestAnimationFrame(cuadro);

// Para medir.mjs: ?medir&archivo=/_local/x.mp3[&solo=…&sin=…][&desde=s]
window.prueba = {
  cargar: (o) => cargar(o),
  tocar, pausar, irA, fijarVelocidad, fijarSeco,
  fijarPruebaPaso: (b) => { pruebaPaso = b; $('#pruebaPaso').checked = b; reprogramar(); },
  fijarPartes: (lista) => { lista.forEach((x, k) => Object.assign(partes[k], x)); partes.forEach(igualar); mostrarPartes(); reprogramar(); },
  escuchar: (on) => { muestras = []; escucha?.port.postMessage(on); },
  resultados: () => ({ ...analizar(), muestras: muestras.length }),
  medirResta,
  medirProcesador,
  fijarPuente, apagar: () => anotar('oculta'), prender: () => { anotar('visible'); return mostrarApagada(); },
  trozo: (desdeS, n) => Array.from(orig[0].subarray(Math.round((desdeS - desde) * sr), Math.round((desdeS - desde) * sr) + n)),
  estado: () => ({ pos: ctx ? (sonando ? posEn(ctx.currentTime) : pos) : 0, sonando, largo, latencia, sr, partes: partes.map((p) => ({ ...p })) }),
};
if (PARAMS.get('archivo')) {
  asegurarCtx();
  window.prueba.listo = cargar({ cancion: PARAMS.get('archivo'), solo: PARAMS.get('solo'), sin: PARAMS.get('sin'), desdeS: segundos(PARAMS.get('desde')) || 0, inst: PARAMS.get('inst') || 'bajo' });
}
