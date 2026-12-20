// Prueba S9, paso 2 (2026-12-20): la parte preparada dentro de la canción entera, sin abrirla en memoria.
// El MP3 original queda como está fuera de las partes; cada parte (con 1 s de margen a cada lado) se vuelve a codificar
// con su mezcla puesta y sus fragmentos reemplazan a los originales, uno por uno (mismo número de fragmentos: el largo
// no cambia). El resultado es otro MP3 que toca un <audio> normal, como la grabación en la app.
//
// El empalme: casi todos los fragmentos de un MP3 guardan parte de su sonido en los anteriores (la «reserva de bytes»).
// Los fragmentos nuevos no la usan (cada uno se basta solo), así que la entrada no tiene problema (el codificador arranca
// unos fragmentos antes, para no empezar desde el silencio). A la salida, el primer fragmento original buscaría su reserva
// en los bytes de antes, que ya no son los suyos: se rearma como «puente», un fragmento de 320 kbps que trae adentro sus
// propios datos (los que estaban en la reserva y los suyos) y, al final, la reserva que espera el que sigue. Así no
// depende de cómo cada decodificador guarda la reserva (devolverla en el fragmento anterior servía con ffmpeg, no con
// Chrome). Se comprueba decodificando: después del empalme el audio tiene que salir idéntico al original.
import { Mp3Encoder } from './lamejs.js?v=mxviciv4';

const $ = (s) => document.querySelector(s);
const PARAMS = new URLSearchParams(location.search);
const MARGEN = 1;        // s de grabación a cada lado de las partes, dentro de lo que se vuelve a codificar
const FUNDIDO = 0.06;    // s de fundido en cada paso
const SUBIR_MAX = 8;
const KBPS = 320;
const ANTES = 4;         // fragmentos que el codificador recibe antes de los que se usan
const EXTRA = 40;        // fragmentos nuevos de más, para elegir dónde volver al original

const mmss = (s) => { s = Math.max(0, s); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
function segundos(txt) { const t = String(txt ?? '').trim().replace(',', '.'); if (!t) return NaN; if (t.includes(':')) { const [m, s] = t.split(':'); return Number(m) * 60 + Number(s); } return Number(t); }
function ganancias(b) { const x = Math.min(1, Math.max(0, b)); return x >= 0.5 ? { inst: 1, resto: 1 - (x - 0.5) * 2 } : { inst: x * 2, resto: 1 }; }
const MEZCLAS = [[0, 'Sin bajo'], [0.25, 'El resto entero · el bajo al 50 %'], [0.5, 'Como en la grabación'], [0.8, 'El bajo entero · el resto al 40 %'], [1, 'Bajo solo']];
const nombre = (v) => MEZCLAS.find((m) => m[0] === v)?.[1] ?? String(v);
const estado = (t) => { $('#estado').textContent = t; };

/* ---------- Los fragmentos de un MP3 ---------- */
const BR1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], SR1 = [44100, 48000, 32000];
/** Tabla de fragmentos (MPEG-1 capa III): dónde está cada uno, cuánto ocupa, su reserva y dónde empiezan sus datos. */
function fragmentos(v) {
  let o = 0;
  if (v[0] === 0x49 && v[1] === 0x44 && v[2] === 0x33) o = 10 + (((v[6] & 0x7f) << 21) | ((v[7] & 0x7f) << 14) | ((v[8] & 0x7f) << 7) | (v[9] & 0x7f)) + (v[5] & 0x10 ? 10 : 0);
  const fr = []; let sr = 0, info = -1;
  while (o + 4 <= v.length) {
    if (v[o] !== 0xff || (v[o + 1] & 0xfe) !== 0xfa) { if (fr.length > 8) break; o++; continue; }
    const prot = v[o + 1] & 1, bri = v[o + 2] >> 4, sri = (v[o + 2] >> 2) & 3, pad = (v[o + 2] >> 1) & 1, mono = (v[o + 3] >> 6) === 3;
    if (bri === 0 || bri === 15 || sri === 3) { o++; continue; }
    const f = SR1[sri], len = Math.floor((144 * BR1[bri] * 1000) / f) + pad;
    const lado = o + 4 + (prot ? 0 : 2), area = lado + (mono ? 17 : 32);
    if (!fr.length && info < 0) {
      const cab = String.fromCharCode(...v.subarray(lado, Math.min(v.length, lado + 40)));
      if (/Xing|Info/.test(cab)) { info = o; o += len; continue; }
    }
    sr ||= f;
    fr.push({ o, len, lado, area, fin: o + len, mono, mdb: (v[lado] << 1) | (v[lado + 1] >> 7) });
    o += len;
  }
  return { fr, sr, info };
}
/** Los bytes de datos que usa un fragmento (la suma de part2_3_length de sus 2 gránulos y canales). */
function usados(v, f) {
  const nch = f.mono ? 1 : 2;
  let bit = 9 + (f.mono ? 5 : 3) + 4 * nch, total = 0;
  const leer = (b, n) => { let x = 0; for (let i = 0; i < n; i++) x = (x << 1) | ((v[f.lado + ((b + i) >> 3)] >> (7 - ((b + i) & 7))) & 1); return x; };
  for (let g = 0; g < 2; g++) for (let c = 0; c < nch; c++) { total += leer(bit, 12); bit += 59; }
  return Math.ceil(total / 8);
}
/** La reserva que el fragmento k espera: los últimos mdb bytes de datos de los fragmentos anteriores. */
function reservaDe(v, fr, k) {
  const n = fr[k].mdb, trozos = [];
  let falta = n;
  for (let j = k - 1; j >= 0 && falta > 0; j--) { const a = fr[j].area, b = fr[j].fin, toma = Math.min(falta, b - a); trozos.unshift(v.subarray(b - toma, b)); falta -= toma; }
  const r = new Uint8Array(n); let p = 0; for (const t of trozos) { r.set(t, p); p += t.length; }
  return r;
}

/** El fragmento k rearmado para no depender de los anteriores (null si no cabe): cabecera de 320 kbps sin CRC, la
    información lateral con main_data_begin = 0, sus datos al principio y, al final, la reserva que espera el que sigue. */
function puente(v, fr, k, sr) {
  const f = fr[k], sig = fr[k + 1]; if (!sig) return null;
  const S = new Uint8Array(f.mdb + (f.fin - f.area)); S.set(reservaDe(v, fr, k)); S.set(v.subarray(f.area, f.fin), f.mdb);
  const u = usados(v, f), nl = f.area - f.lado, largo = Math.floor((144 * 320000) / sr), cabe = largo - 4 - nl;
  if (S.length > cabe || u > S.length || sig.mdb > S.length - u) return null;
  const out = new Uint8Array(largo);
  out[0] = 0xff; out[1] = v[f.o + 1] | 1; out[2] = (0xe << 4) | (v[f.o + 2] & 0x0d); out[3] = v[f.o + 3];
  out.set(v.subarray(f.lado, f.area), 4); out[4] = 0; out[5] &= 0x7f;
  out.set(S.subarray(0, u), 4 + nl); out.set(S.subarray(u), largo - (S.length - u));
  return out;
}

/* ---------- Decodificar sin cambiar la frecuencia ---------- */
async function decodificar(bytes, sr) {
  const ab = await new OfflineAudioContext(2, 1, sr).decodeAudioData(bytes.slice().buffer);
  return [ab.getChannelData(0), ab.getChannelData(Math.min(1, ab.numberOfChannels - 1))];
}
/** Decodifica los fragmentos [a, b) tal cual (sin quitar el retraso del codificador): la muestra 0 es el comienzo del fragmento a. */
const tramoCrudo = (v, fr, a, b, sr) => decodificar(v.subarray(fr[a].o, fr[Math.min(b, fr.length - 1)].o), sr);
/** Dónde se parecen más dos señales (desfase de b respecto de a, entre −lim y +lim). */
function desfase(a, ia, b, ib, n, lim) {
  let mejor = -Infinity, lag = 0;
  for (let d = -lim; d <= lim; d++) {
    let s = 0, na = 0, nb = 0;
    for (let i = 0; i < n; i += 2) { const x = a[ia + i], y = b[ib + i + d]; if (y === undefined || x === undefined) continue; s += x * y; na += x * x; nb += y * y; }
    const c = s / Math.sqrt(na * nb + 1e-12);
    if (c > mejor) { mejor = c; lag = d; }
  }
  return { lag, parecido: mejor };
}
const db = (x) => (x <= 0 ? -Infinity : Math.round(20 * Math.log10(x) * 10) / 10);
function rmsDif(a, b, i0, i1) { let s = 0, e = 0; for (let i = i0; i < i1; i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); s += d * d; e += (b[i] ?? 0) ** 2; } return e > 0 ? Math.sqrt(s / e) : 0; }

/* ---------- El retraso del codificador nuevo ---------- */
let retrasoLame = null;
function codificar(L, R, sr) {
  const enc = new Mp3Encoder(2, sr, KBPS), partes = [];
  const toI16 = (x, i0, n) => { const o = new Int16Array(n); for (let i = 0; i < n; i++) o[i] = Math.max(-32768, Math.min(32767, Math.round((x[i0 + i] ?? 0) * 32767))); return o; };
  for (let i = 0; i < L.length; i += 1152) { const n = Math.min(1152, L.length - i), b = enc.encodeBuffer(toI16(L, i, n), toI16(R, i, n)); if (b.length) partes.push(new Uint8Array(b)); }
  const f = enc.flush(); if (f.length) partes.push(new Uint8Array(f));
  const out = new Uint8Array(partes.reduce((s, p) => s + p.length, 0)); let p = 0; for (const x of partes) { out.set(x, p); p += x.length; }
  return out;
}
async function medirRetrasoLame(sr) {
  if (retrasoLame != null) return retrasoLame;
  const n = sr * 2, L = new Float32Array(n), R = new Float32Array(n);
  let s = 12345; for (let i = 0; i < n; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; L[i] = R[i] = ((s / 0x7fffffff) - 0.5) * 0.5; }
  const bytes = codificar(L, R, sr), [d] = await decodificar(bytes, sr);
  retrasoLame = desfase(L, 4000, d, 4000, 8000, 3000).lag;
  return retrasoLame;
}

/* ---------- Preparar ---------- */
let original = null, srOrig = 0, tabla = null, inst = null, resto = null, inicioPistas = 0;
const partes = [{ a: 237, b: 253, v: 1, k: 1 }, { a: 253, b: 270, v: 0, k: 1 }];
let ultimo = null; // { url, info }

async function leerArchivo(x) { return new Uint8Array(x instanceof Blob ? await x.arrayBuffer() : await (await fetch(x)).arrayBuffer()); }

async function abrir({ cancion, solo, sin, desde }) {
  estado('Abriendo…');
  original = await leerArchivo(cancion);
  tabla = fragmentos(original); srOrig = tabla.sr;
  if (!tabla.fr.length || !srOrig) throw new Error('no es un MP3 (MPEG-1 capa III)');
  inicioPistas = desde;
  [inst, resto] = await Promise.all([leerArchivo(solo).then((b) => decodificar(b, srOrig)), leerArchivo(sin).then((b) => decodificar(b, srOrig))]);
}

/** Los volúmenes (grabación, instrumento, resto) en un segundo de la canción, con los fundidos en los bordes. */
function volumenes(t) {
  const enParte = (x) => { const p = partes.find((q) => x >= q.a && x < q.b); if (!p || p.v === 0.5) return [1, 0, 0]; const g = ganancias(p.v); return [0, g.inst * p.k, g.resto * p.k]; };
  const bs = [...new Set(partes.flatMap((p) => [p.a, p.b]))];
  for (const B of bs) if (Math.abs(t - B) < FUNDIDO / 2) { const a = enParte(B - 1e-4), d = enParte(B + 1e-4), x = (t - (B - FUNDIDO / 2)) / FUNDIDO; return a.map((v, j) => v + (d[j] - v) * x); }
  return enParte(t);
}

async function preparar() {
  const t0 = performance.now(), v = original, fr = tabla.fr, sr = srOrig, F = 1152;
  const D2 = await medirRetrasoLame(sr);
  // la región que se vuelve a codificar: desde 1 s antes de la primera parte hasta 1 s después de la última
  const ini = Math.min(...partes.map((p) => p.a)) - MARGEN, fin = Math.max(...partes.map((p) => p.b)) + MARGEN;
  // tiempo de la canción → muestra «cruda» (sin quitar el retraso del original): se mide contra las pistas
  const s0 = Math.max(0, Math.floor(ini * sr / F) - 20), s1 = Math.min(fr.length - 1, Math.ceil(fin * sr / F) + EXTRA + 60);
  const crudo = await tramoCrudo(v, fr, s0, s1, sr);
  const suma = new Float32Array(inst[0].length); for (let i = 0; i < suma.length; i++) suma[i] = inst[0][i] + resto[0][i];
  const medio = Math.round(((ini + fin) / 2 - inicioPistas) * sr);
  const esperado = Math.round(inicioPistas * sr) - s0 * F + medio; // dónde cae `medio` en lo crudo si no hubiera retraso
  const al = desfase(suma, medio, crudo[0], esperado, 4096, 2600);
  const Dg = al.lag; // muestras crudas de más respecto del tiempo de la canción
  // la mezcla, en muestras crudas absolutas
  for (const p of partes) {
    if (p.v === 0.5) { p.k = 1; continue; }
    const g = ganancias(p.v); let po = 0, pm = 0;
    for (let i = Math.round((p.a - inicioPistas) * sr); i < Math.round((p.b - inicioPistas) * sr); i++) for (let c = 0; c < 2; c++) {
      const o = Math.abs(inst[c][i] + resto[c][i]); if (o > po) po = o;
      const y = Math.abs(g.inst * inst[c][i] + g.resto * resto[c][i]); if (y > pm) pm = y;
    }
    p.k = pm > 1e-6 ? Math.min(SUBIR_MAX, Math.max(1, po / pm)) : 1;
  }
  const P = (c, abs) => {
    const t = (abs - Dg) / sr, [go, gi, gr] = volumenes(t), jo = abs - s0 * F, js = Math.round((abs - Dg) - inicioPistas * sr);
    return go * (crudo[c][jo] ?? 0) + (gi ? gi * (inst[c][js] ?? 0) : 0) + (gr ? gr * (resto[c][js] ?? 0) : 0);
  };
  const fa = Math.floor(ini * sr / F), fbMin = Math.ceil(fin * sr / F), cuantos = fbMin - fa + EXTRA;
  const n = (cuantos + ANTES) * F + F, L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) { const abs = (fa - ANTES) * F + D2 + i; L[i] = P(0, abs); R[i] = P(1, abs); }
  const nuevo = codificar(L, R, sr), tn = fragmentos(nuevo);
  if (tn.fr.length < cuantos + ANTES) throw new Error(`el codificador dio ${tn.fr.length} fragmentos, faltan`);
  if (tn.fr.some((f) => f.mdb !== 0)) throw new Error('el codificador usó la reserva');
  // dónde volver al original: el primer fragmento k ≥ fbMin que se puede rearmar como puente
  let k = -1, pte = null;
  for (let c = fbMin; c < fa + cuantos && !pte; c++) { pte = puente(v, fr, c, sr); if (pte) k = c; }
  if (k < 0) throw new Error('no hubo dónde empalmar');
  const armar = (conPuente) => {
    const trozo = nuevo.subarray(tn.fr[ANTES].o, tn.fr[ANTES + k - fa].o);
    return new Blob([v.subarray(0, fr[fa].o), trozo, conPuente ? pte : v.subarray(fr[k].o, fr[k].fin), v.subarray(fr[k].fin)], { type: 'audio/mpeg' });
  };
  const libre = pte.length, reserva = fr[k].mdb;
  const blob = armar(true), tPrep = Math.round(performance.now() - t0);
  // comprobar: decodificar lo mismo del original y del empalmado
  const vb = new Uint8Array(await blob.arrayBuffer()), tb = fragmentos(vb);
  const a0 = fa - 20, a1 = k + 60;
  const [o0] = await tramoCrudo(v, fr, a0, a1, sr), [e0] = await tramoCrudo(vb, tb.fr, a0, a1, sr);
  const vbs = new Uint8Array(await armar(false).arrayBuffer()), [x0] = await tramoCrudo(vbs, fragmentos(vbs).fr, a0, a1, sr);
  const idx = (fk) => (fk - a0) * F;
  const margen0 = Math.round((ini + 0.1) * sr + Dg), margen1 = Math.round((ini + MARGEN - 0.1) * sr + Dg);
  const info = {
    preparado: tPrep, k, libre, reserva, retrasoOriginal: Dg, retrasoNuevo: D2, parecido: Math.round(al.parecido * 1000) / 1000,
    despues: db(rmsDif(e0, o0, idx(k + 1), idx(k + 60))),
    enElEmpalme: db(rmsDif(e0, o0, idx(k), idx(k + 1))),
    sinArreglo: db(rmsDif(x0, o0, idx(k), idx(k + 1))),
    margen: db(rmsDif(e0, o0, margen0 - a0 * F, margen1 - a0 * F)),
    largoIgual: tb.fr.length === fr.length,
  };
  if (ultimo?.url) URL.revokeObjectURL(ultimo.url);
  ultimo = { url: URL.createObjectURL(blob), info };
  return info;
}

/* ---------- La pantalla ---------- */
const pista = new Audio(); pista.preservesPitch = true;
function pintarPartes() {
  partes.forEach((p, i) => {
    $(`#a${i + 1}`).value = mmss(p.a); $(`#b${i + 1}`).value = mmss(p.b);
    const s = $(`#v${i + 1}`); s.innerHTML = '';
    for (const [val, txt] of MEZCLAS) { const o = document.createElement('option'); o.value = val; o.textContent = txt; o.selected = val === p.v; s.append(o); }
  });
}
function informe(i) {
  return [
    `Preparado en ${(i.preparado / 1000).toFixed(1)} s (se volvieron a codificar ${mmss(Math.min(...partes.map((p) => p.a)) - MARGEN)} a ${mmss(Math.max(...partes.map((p) => p.b)) + MARGEN)}).`,
    `Después del empalme: ${i.despues === -Infinity ? 'idéntico al original' : `${i.despues} dB de diferencia con el original`}; en el fragmento del empalme: ${i.enElEmpalme} dB.`,
    `Sin el puente, ese fragmento daría ${i.sinArreglo} dB (eso sería el chasquido).`,
    `En el margen antes de la parte (lo vuelto a codificar contra el original): ${i.margen} dB; si estuviera corrido daría cerca de 0 dB.`,
    `Puente: ${i.reserva} bytes de reserva adentro, fragmento de ${i.libre} bytes. Mismo número de fragmentos: ${i.largoIgual ? 'sí' : 'NO'}.`,
  ].join('\n');
}
async function prepararYMostrar() {
  $('#preparar').disabled = true; estado('Preparando…');
  try {
    const seguir = !pista.paused, t = pista.currentTime;
    const i = await preparar();
    $('#informe').textContent = informe(i);
    pista.src = ultimo.url;
    if (seguir) { pista.currentTime = t; await pista.play(); }
    estado(''); $('#oir').classList.remove('oculto'); $('#abajo').classList.remove('oculto');
  } catch (e) { estado('No se pudo: ' + (e?.message || e)); console.error(e); }
  $('#preparar').disabled = false;
}
function cuadro() {
  const t = pista.currentTime || 0, k = partes.findIndex((p) => t >= p.a && t < p.b);
  const que = k < 0 ? 'Fuera de las partes · la grabación' : `Parte ${k + 1} · ${nombre(partes[k].v)}`;
  $('#ahora').textContent = que; $('#t').textContent = `${mmss(t)} · ${Math.round(pista.playbackRate * 100)} %`;
  $('#tocar').textContent = pista.paused ? '▶' : '⏸';
  requestAnimationFrame(cuadro);
}

$('#abrir').addEventListener('click', async () => {
  $('#abrir').disabled = true;
  try {
    await abrir({ cancion: $('#cancion').files[0], solo: $('#solo').files[0], sin: $('#sin').files[0], desde: segundos($('#desde').value) || 0 });
    $('#partes').classList.remove('oculto'); await prepararYMostrar();
  } catch (e) { estado('No se pudo abrir: ' + (e?.message || e)); }
  $('#abrir').disabled = false;
});
const listo = () => { $('#abrir').disabled = !($('#cancion').files[0] && $('#solo').files[0] && $('#sin').files[0]); };
['#cancion', '#solo', '#sin'].forEach((s) => $(s).addEventListener('change', listo));
for (const i of [0, 1]) {
  $(`#v${i + 1}`).addEventListener('change', (e) => { partes[i].v = Number(e.target.value); void prepararYMostrar(); });
  for (const l of ['a', 'b']) $(`#${l}${i + 1}`).addEventListener('change', (e) => { const x = segundos(e.target.value); if (isFinite(x)) { partes[i][l] = x; void prepararYMostrar(); } });
}
$('#preparar').addEventListener('click', () => void prepararYMostrar());
$('#tocar').addEventListener('click', () => (pista.paused ? void pista.play() : pista.pause()));
$('#antes1').addEventListener('click', () => { pista.currentTime = partes[0].a - 5; void pista.play(); });
$('#antes2').addEventListener('click', () => { pista.currentTime = partes[1].a - 5; void pista.play(); });
for (const r of [0.5, 0.75, 1]) { const b = document.createElement('button'); b.type = 'button'; b.textContent = `${r * 100} %`; b.addEventListener('click', () => { pista.defaultPlaybackRate = r; pista.playbackRate = r; }); $('#vels').append(b); }
if (PARAMS.get('desde')) $('#desde').value = PARAMS.get('desde');
for (const [i, c] of [[0, 'p1'], [1, 'p2']]) { const [a, b] = (PARAMS.get(c) || '').split('-').map(segundos); if (isFinite(a) && isFinite(b)) { partes[i].a = a; partes[i].b = b; } }
pintarPartes();
requestAnimationFrame(cuadro);

// para probar en el PC: ?archivo=…&solo=…&sin=…&desde=3:50
window.empalme = { abrir, preparar, partes, pista, info: () => ultimo?.info };
if (PARAMS.get('archivo')) {
  window.empalme.listo = abrir({ cancion: PARAMS.get('archivo'), solo: PARAMS.get('solo'), sin: PARAMS.get('sin'), desde: segundos(PARAMS.get('desde')) || 0 })
    .then(() => { $('#partes').classList.remove('oculto'); return prepararYMostrar(); });
}
