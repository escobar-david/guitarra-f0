// Corre los dos afinadores sobre el mismo audio, fuera del hilo de la pantalla.
// - Actual: el de la F0 tal cual (sus filtros, un cuadro cada 1/60 s con las últimas 3072 muestras, mediana y One-Euro).
// - Nuevo: el motor de la S6 (motor/afinador.ts).
import { Afinador } from './motor/afinador.js?v=mxieh64y';
import { crearActual } from './actual.js?v=mxieh64y';

const RELOJ = { ahora: 0 };
const { detectPitch, Tuner } = crearActual(RELOJ);
const caja = () => ({ textContent: '', className: '', style: {}, classList: { add() {}, remove() {}, toggle() {} } });
Tuner.node = { isConnected: true, classList: { add() {}, remove() {} } };
Tuner.view = { noteName: caja(), oct: caja(), dir: caja(), bar: { clientWidth: 300 }, needle: caja(), hz: caja(), cents: caja(), str: caja(), strBtns: {}, strNames: {} };
for (let s = 1; s <= 6; s++) { Tuner.view.strBtns[s] = caja(); Tuner.view.strNames[s] = caja(); }
Tuner.filt = { x: null, dx: 0, t: 0, ok: false, lastAt: 0, holdM: null, hist: [], cand: [] };

// Filtros del micrófono de la F0 (Web Audio toma Q en dB en pasaaltos y pasabajos)
function biquad(sr, tipo, f, qDb) {
  const w = 2 * Math.PI * f / sr, c = Math.cos(w), s = Math.sin(w), al = s / (2 * Math.pow(10, qDb / 20));
  const b = tipo === 'pasaaltos' ? [(1 + c) / 2, -(1 + c), (1 + c) / 2] : [(1 - c) / 2, 1 - c, (1 - c) / 2], a0 = 1 + al;
  const k = { b0: b[0] / a0, b1: b[1] / a0, b2: b[2] / a0, a1: -2 * c / a0, a2: (1 - al) / a0 };
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x) => { const y = k.b0 * x + k.b1 * x1 + k.b2 * x2 - k.a1 * y1 - k.a2 * y2; x2 = x1; x1 = x; y2 = y1; y1 = y; return y; };
}

let sr = 48000, nuevo = null, hp1, hp2, lp, salto = 800;
const N = 3072, anillo = new Float32Array(N), ventana = new Float32Array(N);
let escritas = 0, pendientes = 0, enviadas = 0, energia = 0, nEnergia = 0;
const estado = { viejo: null, nuevo: null, puerta: false, nivel: -120, ms: 0 };
let msNuevo = 0, nNuevo = 0;

function correrViejo() {
  RELOJ.ahora = escritas / sr * 1000;
  const ini = escritas % N;
  ventana.set(anillo.subarray(ini), 0); ventana.set(anillo.subarray(0, ini), N - ini);
  Tuner.onPitch(detectPitch(ventana, sr));
  const f = Tuner.filt;
  estado.viejo = f.lastAt > 0 && RELOJ.ahora - f.lastAt <= 240 ? f.holdM / 100 : null;
}

function procesar(b) {
  const t0 = performance.now();
  const ls = nuevo.empujar(b);
  msNuevo += performance.now() - t0; nNuevo += ls.length;
  if (ls.length) { const l = ls[ls.length - 1]; estado.nuevo = l.midi; estado.puerta = l.puerta; }
  for (let i = 0; i < b.length; i++) {
    const v = lp(hp2(hp1(b[i])));
    anillo[escritas % N] = v; escritas++; pendientes++;
    energia += b[i] * b[i]; nEnergia++;
    if (pendientes >= salto && escritas >= N) { pendientes = 0; correrViejo(); }
  }
  if (escritas - enviadas >= sr / 30) {
    enviadas = escritas;
    estado.nivel = 10 * Math.log10(energia / Math.max(1, nEnergia) + 1e-12); energia = 0; nEnergia = 0;
    estado.ms = nNuevo ? msNuevo / nNuevo : 0;
    postMessage(estado);
  }
}

self.onmessage = (e) => {
  if (e.data && e.data.tipo === 'inicio') {
    sr = e.data.sr; salto = Math.round(sr / 60);
    nuevo = new Afinador(sr);
    hp1 = biquad(sr, 'pasaaltos', 68, 0.7); hp2 = biquad(sr, 'pasaaltos', 68, 0.7); lp = biquad(sr, 'pasabajos', 1500, 0.7);
    e.ports[0].onmessage = (m) => procesar(m.data);
  }
};
