// Trabajador de la S8: separa la guitarra con HTDemucs de 6 pistas (ONNX) en el navegador.
// Recibe la mezcla (estéreo, 44,1 kHz) y devuelve, por partes, «solo la guitarra» y «sin la guitarra» en 16 bits.
// Trozos de 7,8 s (343 980 muestras) con un cuarto de solape y fundido lineal, como infer.py del modelo publicado.
import * as ort from 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.webgpu.min.mjs';

ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
// En un PC con dos tarjetas, la más potente (en el teléfono no cambia nada).
ort.env.webgpu.powerPreference = 'high-performance';

const N = 343980, SOLAPE = N >> 2, PASO = N - SOLAPE, GUITARRA = 4, PISTAS = 6;
const CACHE = 's8-modelo-v1';

const decir = (m, transferir = []) => postMessage(m, transferir);

async function bajarModelo(url) {
  const cache = 'caches' in self ? await caches.open(CACHE) : null;
  const guardado = cache ? await cache.match(url) : null;
  if (guardado) { decir({ tipo: 'modelo', fase: 'cache' }); return new Uint8Array(await guardado.arrayBuffer()); }
  const r = await fetch(url);
  if (!r.ok) throw new Error('No se pudo bajar el modelo (' + r.status + ')');
  const total = Number(r.headers.get('content-length')) || 0;
  const lector = r.body.getReader(), partes = [];
  let van = 0, ultimo = 0;
  for (;;) {
    const { done, value } = await lector.read();
    if (done) break;
    partes.push(value); van += value.length;
    const ahora = performance.now();
    if (ahora - ultimo > 250) { ultimo = ahora; decir({ tipo: 'modelo', fase: 'bajando', van, total }); }
  }
  const bytes = new Uint8Array(van);
  let p = 0; for (const x of partes) { bytes.set(x, p); p += x.length; }
  if (cache) { try { await cache.put(url, new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } })); } catch (e) { decir({ tipo: 'nota', texto: 'No se pudo guardar el modelo en el teléfono: ' + e.message }); } }
  return bytes;
}

// Ventana: sube en el primer cuarto, plana, baja en el último cuarto.
function ventana() {
  const w = new Float32Array(N).fill(1);
  for (let i = 0; i < SOLAPE; i++) { const v = i / (SOLAPE - 1); w[i] = v; w[N - 1 - i] = v; }
  return w;
}
const a16 = (x) => { const v = Math.max(-1, Math.min(1, x)); return v < 0 ? v * 32768 : v * 32767; };

self.onmessage = async (ev) => {
  const { izq, der, motor, urlModelo, hilos } = ev.data;
  try {
    const t0 = performance.now();
    if (motor === 'wasm') ort.env.wasm.numThreads = hilos;
    const bytes = await bajarModelo(urlModelo);
    const t1 = performance.now();
    decir({ tipo: 'modelo', fase: 'abriendo' });
    const sesion = await ort.InferenceSession.create(bytes, { executionProviders: [motor], graphOptimizationLevel: 'all' });
    const t2 = performance.now();

    const total = izq.length, n = Math.max(1, Math.ceil(total / PASO)), w = ventana();
    // Acumuladores de un trozo (lo que se suma desde el trozo anterior queda al principio).
    const acG = [new Float32Array(N), new Float32Array(N)], acR = [new Float32Array(N), new Float32Array(N)], acW = new Float32Array(N);
    const entrada = new Float32Array(2 * N);
    const tiempos = [];
    for (let i = 0; i < n; i++) {
      const ini = i * PASO, fin = Math.min(ini + N, total), largo = fin - ini;
      entrada.fill(0);
      entrada.set(izq.subarray(ini, fin), 0);
      entrada.set(der.subarray(ini, fin), N);
      const ta = performance.now();
      const salida = await sesion.run({ mix: new ort.Tensor('float32', entrada, [1, 2, N]) });
      const st = await salida.stems.getData(true); // [1, 6, 2, N]
      tiempos.push(performance.now() - ta);
      for (let c = 0; c < 2; c++) {
        const g = acG[c], r = acR[c];
        for (let k = 0; k < largo; k++) {
          let resto = 0;
          for (let s = 0; s < PISTAS; s++) if (s !== GUITARRA) resto += st[(s * 2 + c) * N + k];
          g[k] += st[(GUITARRA * 2 + c) * N + k] * w[k];
          r[k] += resto * w[k];
        }
      }
      for (let k = 0; k < largo; k++) acW[k] += w[k];
      // Lo que ya no va a recibir más trozos queda listo: hasta donde empieza el siguiente.
      const listo = i === n - 1 ? largo : PASO;
      const g16 = new Int16Array(listo * 2), r16 = new Int16Array(listo * 2);
      for (let k = 0; k < listo; k++) {
        const d = Math.max(acW[k], 1e-8);
        g16[2 * k] = a16(acG[0][k] / d); g16[2 * k + 1] = a16(acG[1][k] / d);
        r16[2 * k] = a16(acR[0][k] / d); r16[2 * k + 1] = a16(acR[1][k] / d);
      }
      for (const a of [acG[0], acG[1], acR[0], acR[1], acW]) { a.copyWithin(0, PASO); a.fill(0, N - PASO); }
      decir({ tipo: 'parte', i, n, ms: tiempos[i], guitarra: g16.buffer, resto: r16.buffer }, [g16.buffer, r16.buffer]);
      salida.stems.dispose?.();
    }
    await sesion.release?.();
    decir({ tipo: 'fin', msBajar: t1 - t0, msAbrir: t2 - t1, msTrozos: tiempos, msTotal: performance.now() - t0 });
  } catch (e) {
    decir({ tipo: 'error', texto: String(e && e.message || e) });
  }
};
