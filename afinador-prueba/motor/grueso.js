// Etapa gruesa: qué nota es. Autocorrelación normalizada (NSDF) por FFT + desempate por suma de armónicos.
// Es el mismo algoritmo de detectPitch en la F0, sin la puerta de ruido fija (la puerta ahora es adaptativa y vive afuera).

                                                           
/** Una nota posible en este cuadro: v es la periodicidad (NSDF) y s el puntaje combinado con la suma de armónicos (0..1). */
                                                                              // h: suma de armónicos, relativa a la mayor del cuadro
                                                                                

class FFT {
           cos              ;          sin              ;          rev             ;
           n        ;
  constructor(n        ) {
    this.n = n;
    const half = n >> 1, bits = Math.round(Math.log2(n));
    this.cos = new Float64Array(half); this.sin = new Float64Array(half); this.rev = new Uint32Array(n);
    for (let i = 0; i < half; i++) { const a = -2 * Math.PI * i / n; this.cos[i] = Math.cos(a); this.sin[i] = Math.sin(a); }
    for (let i = 0; i < n; i++) { let x = i, r = 0; for (let b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; } this.rev[i] = r; }
  }
  correr(re              , im              , inversa         )       {
    const N = this.n, { cos, sin, rev } = this;
    for (let i = 0; i < N; i++) { const j = rev[i]; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let len = 2; len <= N; len <<= 1) {
      const half = len >> 1, step = N / len;
      for (let i = 0; i < N; i += len) for (let j = 0; j < half; j++) {
        const k = j * step, c = cos[k], s = inversa ? -sin[k] : sin[k];
        const tre = re[i + j + half] * c - im[i + j + half] * s, tim = re[i + j + half] * s + im[i + j + half] * c;
        re[i + j + half] = re[i + j] - tre; im[i + j + half] = im[i + j] - tim; re[i + j] += tre; im[i + j] += tim;
      }
    }
    if (inversa) for (let i = 0; i < N; i++) { re[i] /= N; im[i] /= N; }
  }
}

export class DetectorGrueso {
           fft     ;          re              ;          im              ;          mag              ;          pref              ;          nsdf              ;
           sr        ;          N        ;          fmin        ;          fmax        ;
  constructor(sr        , N        , fmin = 60, fmax = 1400) {
    this.sr = sr; this.N = N; this.fmin = fmin; this.fmax = fmax;
    const n = N <= 2048 ? 4096 : 8192;
    this.fft = new FFT(n); this.re = new Float64Array(n); this.im = new Float64Array(n); this.mag = new Float64Array(n >> 1);
    this.pref = new Float64Array(N + 1); this.nsdf = new Float64Array(Math.floor(sr / fmin) + 4);
  }

  detectar(buf              )                {
    const c = this.candidatos(buf, 0.72); // como en la F0
    if (!c) return null;
    const g = c.lista[c.mejor];
    return { freq: g.freq, claridad: g.v };
  }

  /** Todas las notas posibles del cuadro (picos de la NSDF de al menos la mitad del más alto), con la que elegiría el detector solo. */
  candidatos(buf              , piso = 0.5)                    {
    const { sr, N, re, im, mag, pref, nsdf } = this, n = this.fft.n;
    let mean = 0; for (let i = 0; i < N; i++) mean += buf[i]; mean /= N;
    re.fill(0); im.fill(0); pref[0] = 0;
    for (let i = 0; i < N; i++) { const d = buf[i] - mean; re[i] = d; pref[i + 1] = pref[i] + d * d; }
    if (pref[N] <= 0) return null;
    this.fft.correr(re, im, false);
    const half = n >> 1, maxBin = Math.min(half - 1, Math.ceil(3400 * n / sr));
    for (let i = 0; i <= maxBin; i++) mag[i] = Math.hypot(re[i], im[i]);
    for (let i = 0; i < n; i++) { re[i] = re[i] * re[i] + im[i] * im[i]; im[i] = 0; }
    this.fft.correr(re, im, true);

    const tauMin = Math.max(4, Math.floor(sr / this.fmax)), tauMax = Math.min(N - 20, Math.floor(sr / this.fmin));
    const tot = pref[N];
    for (let tau = 0; tau <= tauMax + 2; tau++) { const m = pref[N - tau] + (tot - pref[tau]); nsdf[tau] = m > 0 ? 2 * re[tau] / m : 0; }

    // Se salta el lóbulo de retardo 0 desde el principio (no desde tauMin): en las notas agudas, el primer
    // lóbulo después de tauMin ya es el período verdadero, y saltarlo daba la octava de abajo (error de la F0).
    const picos           = []; let pos = 1;
    while (pos < tauMax && nsdf[pos] > 0) pos++;
    while (pos < tauMax) {
      while (pos < tauMax && nsdf[pos] <= 0) pos++;
      if (pos >= tauMax) break;
      let mx = pos; while (pos < tauMax && nsdf[pos] > 0) { if (nsdf[pos] > nsdf[mx]) mx = pos; pos++; }
      if (mx >= tauMin) picos.push(mx);
    }
    if (!picos.length) return null;
    let gmax = -1; for (const p of picos) if (nsdf[p] > gmax) gmax = nsdf[p];
    if (gmax < 0.5) return null;

    const binW = sr / n, w = [1.0, 0.85, 0.75, 0.55, 0.40];
    const cands                                        = []; let maxH = 1e-12;
    for (const p of picos) {
      if (nsdf[p] < piso * gmax) continue;
      const f0 = sr / p; let hs = 0, tw = 0;
      for (let h = 1; h <= 5; h++) {
        const fh = f0 * h; if (fh > 3400) break;
        const b = Math.round(fh / binW), b0 = Math.max(0, b - 1), b1 = Math.min(half - 1, b + 1);
        hs += w[h - 1] * Math.max(mag[b0], mag[b], mag[b1]); tw += w[h - 1];
      }
      const hv = tw > 0 ? hs / tw : 0; if (hv > maxH) maxH = hv;
      cands.push({ p, v: nsdf[p], h: hv });
    }
    const lista              = []; let mejor = 0, mejorS = -1;
    for (const c of cands) {
      const b = c.p, x0 = nsdf[b - 1], x1 = nsdf[b], x2 = nsdf[b + 1], den = x0 + x2 - 2 * x1;
      const sh = den !== 0 ? 0.5 * (x0 - x2) / den : 0;
      const sc = 0.68 * c.v + 0.32 * (c.h / maxH);
      // el detector solo elige entre los picos casi tan periódicos como el mejor (80 %)
      if (c.v >= 0.80 * gmax && sc > mejorS) { mejorS = sc; mejor = lista.length; }
      lista.push({ freq: sr / (b + (Math.abs(sh) < 1 ? sh : 0)), v: x1, s: sc, h: c.h / maxH });
    }
    return { gmax, lista, mejor };
  }
}
