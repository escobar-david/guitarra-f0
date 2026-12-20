// Prueba S9: cada parte separada con su mezcla, sin loop (2026-12-20).
// La grabación y las dos pistas separadas van en UN solo nodo de Signalsmith Stretch (6 canales: grabación, instrumento y
// resto, en estéreo), así quedan alineadas muestra a muestra a cualquier velocidad. La mezcla es solo el volumen de cada
// par de canales: al cruzar el borde de una parte no se rearma nada, los volúmenes cambian en el reloj del audio
// (programados de antemano, así siguen con la pantalla apagada).
import SignalsmithStretch from './SignalsmithStretch.mjs?v=mxvat6dx';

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
  if (!ctx) { ctx = new AudioContext({ latencyHint: 'playback' }); sr = ctx.sampleRate; }
  return ctx;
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
  const ab = await ctx.decodeAudioData(await leer(cancion));
  desde = Math.max(0, Math.min(desdeS || 0, Math.max(0, ab.duration - 5)));
  largo = Math.min(VENTANA, ab.duration - desde);
  const n = Math.round(largo * sr);
  orig = cortar(ab, desde, n);
  if (solo && sin) {
    estadoTxt('Abriendo las pistas separadas…');
    const [a, b] = await Promise.all([leer(solo), leer(sin)]);
    inst = cortar(await ctx.decodeAudioData(a), desde, n);
    resto = cortar(await ctx.decodeAudioData(b), desde, n);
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
  partes.forEach(igualar);
  pos = Math.max(0, partes[0].a - 5);
  mostrarPartes();
  const seg = ((performance.now() - t0) / 1000).toFixed(1);
  estadoTxt(`Listo en ${seg} s: ${Math.round(largo)} s desde el ${mmss(desde)}${sintetico ? ', con los graves separados por filtro' : ', con tus pistas separadas'}.`);
  $('#resto').classList.remove('oculto'); $('#abajo').classList.remove('oculto');
}

async function armarNodo() {
  if (nodo) { try { nodo.disconnect(); } catch { /* nada */ } }
  nodo = await SignalsmithStretch(ctx, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [6] });
  await nodo.configure({ blockMs: BLOQUE_MS });
  latencia = Number(await nodo.latency()) || 0.3;
  await nodo.addBuffers([orig[0], orig[1], inst[0], inst[1], resto[0], resto[1]]);
  const sp = ctx.createChannelSplitter(6);
  nodo.connect(sp);
  master = ctx.createGain(); master.gain.value = 0; master.connect(ctx.destination);
  const par = (i) => { const m = ctx.createChannelMerger(2), g = ctx.createGain(); sp.connect(m, i, 0); sp.connect(m, i + 1, 1); m.connect(g); g.connect(master); return g; };
  gO = par(0); gI = par(2); gR = par(4);
  gO.gain.value = 1; gI.gain.value = 0; gR.gain.value = 0;
  if (MEDIR) await armarEscucha();
}

/** Con ?medir: lo que sale, bloque por bloque (volumen y el salto más grande entre dos muestras seguidas). */
async function armarEscucha() {
  const codigo = `class E extends AudioWorkletProcessor {
    constructor() { super(); this.on = false; this.p = 0; this.port.onmessage = (e) => { this.on = e.data; }; }
    process(ins) {
      const x = ins[0];
      if (this.on && x && x.length) { const c = x[0]; let s = 0, d = 0, p = this.p;
        for (let i = 0; i < c.length; i++) { const v = c[i]; s += v * v; const dd = Math.abs(v - p); if (dd > d) d = dd; p = v; }
        this.p = p; this.port.postMessage([currentTime, Math.sqrt(s / c.length), d]); }
      return true;
    } }
  registerProcessor('escucha', E);`;
  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([codigo], { type: 'text/javascript' })));
  escucha = new AudioWorkletNode(ctx, 'escucha');
  const mudo = ctx.createGain(); mudo.gain.value = 0;
  master.connect(escucha); escucha.connect(mudo); mudo.connect(ctx.destination);
  escucha.port.onmessage = (e) => muestras.push(e.data);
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
  if (!nodo) return;
  void ctx.resume();
  const now = ctx.currentTime, t0 = now + latencia + 0.05;
  pos = Math.max(0, Math.min(largo - 0.5, desdeI));
  mapa = [{ t: t0, I: pos, r: vel }];
  nodo.schedule({ active: true, output: t0, input: pos, rate: vel });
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
  nodo.schedule({ active: false, output: now + 0.03 });
  sonando = false; pintarBoton();
}
function irA(I) { if (sonando) tocar(I); else pos = Math.max(0, Math.min(largo - 0.5, I)); }
function fijarVelocidad(r) {
  if (sonando) {
    const now = ctx.currentTime, t1 = now + latencia + 0.05, I1 = posEn(t1);
    mapa = mapa.filter((m, k) => m.t <= t1 && (mapa[k + 1]?.t ?? Infinity) > now - 1);
    mapa.push({ t: t1, I: I1, r });
    nodo.schedule({ active: true, output: t1, input: I1, rate: r });
    vel = r;
    programar(now);
  } else vel = r;
  document.querySelectorAll('#vels button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.v) === r)));
}
/** Cambiar la mezcla, un borde o la forma del paso: desde ya, en 40 ms. */
function reprogramar() { if (sonando) programar(ctx.currentTime + 0.005, 0.04); }

/* ---------- La pantalla ---------- */
function pintarBoton() { const b = $('#tocar'); b.textContent = sonando ? '⏸' : '▶'; b.setAttribute('aria-label', sonando ? 'Pausa' : 'Tocar'); }
function mostrarPartes() {
  partes.forEach((p, k) => {
    $(`#a${k + 1}`).value = p.a; $(`#b${k + 1}`).value = p.b;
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
  if (nodo) {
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
  try { await cargar({ cancion: archivo(), solo: $('#solo').files[0], sin: $('#sin').files[0], desdeS: Number($('#desde').value) || 0, inst: $('#inst').value }); }
  catch (e) { estadoTxt('No se pudo abrir: ' + (e?.message || e)); }
  $('#cargar').disabled = !archivo();
});
for (const k of [1, 2]) {
  const p = partes[k - 1];
  $(`#v${k}`).addEventListener('change', (e) => { p.v = Number(e.target.value); igualar(p); reprogramar(); });
  for (const lado of ['a', 'b']) $(`#${lado}${k}`).addEventListener('change', (e) => {
    const v = Number(e.target.value); if (!isFinite(v)) return;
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
$('#barra').addEventListener('pointerdown', (e) => { if (!largo) return; const r = e.currentTarget.getBoundingClientRect(); irA(((e.clientX - r.left) / r.width) * largo); });
if (MEDIR) $('#soloMedir').classList.remove('oculto');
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
  estado: () => ({ pos: ctx ? (sonando ? posEn(ctx.currentTime) : pos) : 0, sonando, largo, latencia, sr, partes: partes.map((p) => ({ ...p })) }),
};
if (PARAMS.get('archivo')) {
  asegurarCtx();
  window.prueba.listo = cargar({ cancion: PARAMS.get('archivo'), solo: PARAMS.get('solo'), sin: PARAMS.get('sin'), desdeS: Number(PARAMS.get('desde')) || 0, inst: PARAMS.get('inst') || 'bajo' });
}
