// El afinador de la F0, cortado de prototipo/sesion-f0.html por armar-web.mjs. No editar a mano.
export function crearActual(RELOJ) {
var performance = { now: function(){ return RELOJ.ahora; } };
var OPEN_MIDI = {6:40,5:45,4:50,3:55,2:59,1:64};
function noteName(pc){ return String(pc); }
function median(a){ if (!a.length) return null; var s = a.slice().sort(function(x,y){return x-y;}); var m = s.length >> 1; return s.length % 2 ? s[m] : (s[m-1] + s[m]) / 2; }
var YBUF = null, YFFT = {};
function fftTbl(N){
  if (YFFT[N]) return YFFT[N];
  var half = N >> 1, cos = new Float64Array(half), sin = new Float64Array(half), rev = new Uint32Array(N), bits = Math.round(Math.log(N) / Math.LN2), i, b;
  for (i = 0; i < half; i++) { var a = -2 * Math.PI * i / N; cos[i] = Math.cos(a); sin[i] = Math.sin(a); }
  for (i = 0; i < N; i++) { var x = i, r = 0; for (b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; } rev[i] = r; }
  YFFT[N] = {cos:cos, sin:sin, rev:rev, re:new Float64Array(N), im:new Float64Array(N), mag:new Float64Array(half), pref:new Float64Array(N + 1)};
  return YFFT[N];
}
function fftRun(re, im, inv, tbl){
  var N = re.length, cos = tbl.cos, sin = tbl.sin, rev = tbl.rev, i, j, len, half, step, k, c, s, tre, tim;
  for (i = 0; i < N; i++) { j = rev[i]; if (i < j) { tre = re[i]; re[i] = re[j]; re[j] = tre; tim = im[i]; im[i] = im[j]; im[j] = tim; } }
  for (len = 2; len <= N; len <<= 1) {
    half = len >> 1; step = N / len;
    for (i = 0; i < N; i += len) {
      for (j = 0; j < half; j++) {
        k = j * step; c = cos[k]; s = inv ? -sin[k] : sin[k];
        tre = re[i + j + half] * c - im[i + j + half] * s;
        tim = re[i + j + half] * s + im[i + j + half] * c;
        re[i + j + half] = re[i + j] - tre; im[i + j + half] = im[i + j] - tim;
        re[i + j] += tre; im[i + j] += tim;
      }
    }
  }
  if (inv) { var invN = 1 / N; for (i = 0; i < N; i++) { re[i] *= invN; im[i] *= invN; } }
}
function detectPitch(buf, sr){
  /* Cola reciente (3072 muestras ≈ 64 ms a 48 kHz) a tasa completa con autocorrelación por FFT + suma armónica */
  var len = buf.length, off = len > 3072 ? len - 3072 : 0, N = len - off, mean = 0, i;
  for (i = 0; i < N; i++) mean += buf[off + i];
  mean /= N;
  var rms = 0;
  for (i = 0; i < N; i++) { var v = buf[off + i] - mean; rms += v * v; }
  rms = Math.sqrt(rms / N); if (rms < 0.007) return null;

  var fftN = N <= 2048 ? 4096 : 8192, tbl = fftTbl(fftN), re = tbl.re, im = tbl.im, mag = tbl.mag, pref = tbl.pref;
  for (i = 0; i < fftN; i++) { re[i] = 0; im[i] = 0; }
  pref[0] = 0;
  for (i = 0; i < N; i++) { var d0 = buf[off + i] - mean; re[i] = d0; pref[i + 1] = pref[i] + d0 * d0; }
  fftRun(re, im, false, tbl);

  var halfN = fftN >> 1, maxBin = Math.min(halfN - 1, Math.ceil(3400 * fftN / sr));
  for (i = 0; i <= maxBin; i++) mag[i] = Math.sqrt(re[i] * re[i] + im[i] * im[i]);
  for (i = 0; i < fftN; i++) { re[i] = re[i] * re[i] + im[i] * im[i]; im[i] = 0; }
  fftRun(re, im, true, tbl);

  var tauMin = Math.max(4, Math.floor(sr / 1400)), tauMax = Math.min(N - 20, Math.floor(sr / 60));
  if (tauMax <= tauMin + 2) return null;
  if (!YBUF || YBUF.length < tauMax + 3) YBUF = new Float32Array(tauMax + 3);
  var nsdf = YBUF, totalE = pref[N], tau;
  for (tau = 0; tau <= tauMax + 2; tau++) {
    var m = pref[N - tau] + (totalE - pref[tau]);
    nsdf[tau] = m > 0 ? (2 * re[tau]) / m : 0;
  }

  /* El lóbulo de retardo 0 se salta desde el principio: saltarlo desde tauMin perdía el período de las notas sobre ~900 Hz (leía la octava de abajo) */
  var peaks = [], pos = 1;
  while (pos < tauMax && nsdf[pos] > 0) pos++;
  while (pos < tauMax) {
    while (pos < tauMax && nsdf[pos] <= 0) pos++;
    if (pos >= tauMax) break;
    var maxIdx = pos;
    while (pos < tauMax && nsdf[pos] > 0) { if (nsdf[pos] > nsdf[maxIdx]) maxIdx = pos; pos++; }
    if (maxIdx >= tauMin) peaks.push(maxIdx);
  }
  if (!peaks.length) return null;
  var globalMax = -1;
  for (i = 0; i < peaks.length; i++) if (nsdf[peaks[i]] > globalMax) globalMax = nsdf[peaks[i]];
  if (globalMax < 0.62) return null;

  var binW = sr / fftN, wts = [1.0, 0.85, 0.75, 0.55, 0.40], cands = [], maxHss = 1e-9;
  for (i = 0; i < peaks.length; i++) {
    var p = peaks[i];
    if (nsdf[p] >= 0.72 * globalMax) {
      var f0 = sr / p, hsum = 0, totW = 0, h;
      for (h = 1; h <= 5; h++) {
        var fh = f0 * h; if (fh > 3400) break;
        var b = Math.round(fh / binW);
        var b0 = b > 0 ? b - 1 : 0, b1 = b + 1 < halfN ? b + 1 : halfN - 1;
        var pk = mag[b0]; if (mag[b] > pk) pk = mag[b]; if (mag[b1] > pk) pk = mag[b1];
        hsum += wts[h - 1] * pk; totW += wts[h - 1];
      }
      var hss = totW > 0 ? hsum / totW : 0;
      if (hss > maxHss) maxHss = hss;
      cands.push({p:p, nsdf:nsdf[p], hss:hss});
    }
  }
  if (!cands.length) return null;
  var winner = cands[0], bestSc = -1;
  for (i = 0; i < cands.length; i++) {
    var c = cands[i], sc = 0.68 * c.nsdf + 0.32 * (c.hss / maxHss);
    if (c.nsdf >= 0.80 * globalMax && sc > bestSc) { bestSc = sc; winner = c; }
  }
  var best = winner.p, x0 = nsdf[best - 1], x1 = nsdf[best], x2 = nsdf[best + 1], den = x0 + x2 - 2 * x1;
  var shift = den !== 0 ? 0.5 * (x0 - x2) / den : 0;
  var period = best + (Math.abs(shift) < 1 ? shift : 0);
  return {freq: sr / period, clarity: x1, rms: rms};
}
function hzMidi(f){ return 69 + 12 * Math.log(f / 440) / Math.LN2; }


var Tuner = {
  node:null, view:null,
  filt: {x:null, dx:0, t:0, ok:false, lastAt:0, holdM:null, hist:[], cand:[]},
  visPct:50, targetPct:50, lastDraw:0,
  mapCents: function(c){
    var a = Math.min(50, Math.abs(c)), s = c < 0 ? -1 : 1;
    return 50 + s * (a <= 15 ? a * 1.5 : 22.5 + (a - 15) * (27.5 / 35));
  },
  renderFrame: function(){
    var v = this.view; if (!v) return;
    var now = performance.now();
    if (this.filt.lastAt && now - this.filt.lastAt > 240) this.node.classList.add('tn-dim');
    if (this.filt.lastAt && now - this.filt.lastAt > 1400) { this.reset(); return; }
    var dt = this.lastDraw ? Math.max(0.004, Math.min(0.05, (now - this.lastDraw) / 1000)) : 0.016;
    this.lastDraw = now;
    var k = 1 - Math.exp(-18 * dt);
    this.visPct += (this.targetPct - this.visPct) * k;
    var w = v.bar.clientWidth || 300;
    var dx = (this.visPct - 50) * 0.01 * w;
    v.needle.style.transform = 'translate3d(' + dx.toFixed(2) + 'px,0,0)';
  },
  reset: function(){
    this.filt = {x:null, dx:0, t:0, ok:false, lastAt:0, holdM:null, hist:[], cand:[]};
    this.visPct = 50; this.targetPct = 50; this.lastDraw = 0;
    var v = this.view; if (!v) return;
    this.node.classList.remove('tn-dim');
    v.noteName.textContent = '—'; v.oct.textContent = '';
    v.dir.textContent = ''; v.dir.className = 'tn-dir';
    v.needle.style.transform = 'translate3d(0,0,0)'; v.needle.classList.remove('ok');
    v.hz.textContent = '— Hz'; v.cents.textContent = '— cents'; v.str.textContent = '';
    [6,5,4,3,2,1].forEach(function(s){
      v.strNames[s].textContent = noteName(OPEN_MIDI[s] % 12);
      v.strBtns[s].className = 'tn-str';
    });
  },
  build: function(){
    var self = this; this.node = el('div', {class:'tool', 'data-tool':'afinador'});
    if (!MIC_OK) {
      this.node.append(el('div', {class:'tool-h'}, el('h3', null, 'Afinador')),
        el('p', null, IN_CLAUDE ? 'El afinador necesita el sonido del micrófono, y las páginas de Claude no se lo entregan a la página. Úsalo en la versión web con micrófono, que también funciona en el teléfono:' : 'Este navegador no permite el micrófono en esta dirección. Ábrelo desde la versión web:'),
        el('p', null, el('a', {href:WEB_URL, target:'_blank', rel:'noopener'}, WEB_URL)),
        el('p', {class:'small muted'}, 'En el computador también sirve prototipo\\abrir-local.cmd.'));
      return this.node;
    }
    var strBtns = {}, strNames = {}, strRow = el('div', {class:'tn-strings'});
    [6,5,4,3,2,1].forEach(function(s){
      var nm = el('b', null, noteName(OPEN_MIDI[s] % 12));
      var cell = el('div', {class:'tn-str'}, el('span', null, s + 'ª'), nm);
      strBtns[s] = cell; strNames[s] = nm; strRow.append(cell);
    });
    var noteNameEl = document.createTextNode('—'), octEl = el('small', null, '');
    var noteEl = el('div', {class:'tn-note', 'aria-live':'polite'}, noteNameEl, octEl);
    var dirEl = el('div', {class:'tn-dir'}, '');
    var needle = el('div', {class:'tn-needle'});
    var bar = el('div', {class:'tn-bar'}, el('div', {class:'tn-zone'}), el('div', {class:'tn-tick', style:'left:27.5%'}), el('div', {class:'tn-tick', style:'left:72.5%'}), needle);
    var hzEl = el('span', null, '— Hz'), centsEl = el('span', null, '— cents'), strEl = el('span', null, '');
    var meta = el('div', {class:'tn-meta'}, hzEl, centsEl, strEl);
    this.view = {noteName:noteNameEl, oct:octEl, dir:dirEl, bar:bar, needle:needle, hz:hzEl, cents:centsEl, str:strEl, strBtns:strBtns, strNames:strNames};
    this.node.append(el('div', {class:'tool-h'}, el('h3', null, 'Afinador'), Tools.micButton()), strRow,
      el('div', {class:'tn-read'}, noteEl, dirEl),
      bar, meta,
      el('p', {class:'small muted'}, 'Centro con más detalle (±15 cents); verde en ±2 cents (sale en ±3). Para un bend, toca primero la nota de destino pisada y luego sube la cuerda hasta verla en verde.'));
    Mic.listen(function(r){ self.onPitch(r); });
    return this.node;
  },
  onPitch: function(r){
    if (!this.view || !this.node.isConnected) return;
    if (!r || r.clarity < 0.74 || r.freq < 60 || r.freq > 1400) return;
    var now = performance.now(), f = this.filt;
    var mc = hzMidi(r.freq) * 100;
    /* Guardia universal: cualquier salto > 1,5 semitonos exige 2 cuadros coherentes antes de cambiar de nota */
    if (f.holdM !== null && (now - f.lastAt) < 350 && Math.abs(mc - f.holdM) > 150) {
      if (!f.cand.length || Math.abs(mc - f.cand[f.cand.length - 1]) < 60) f.cand.push(mc);
      else f.cand = [mc];
      if (f.cand.length < 2) return;
      f.hist = f.cand.slice(); f.cand = []; f.x = null;
    } else {
      f.cand = [];
    }
    if ((now - f.lastAt) > 250) f.hist = [];
    f.hist.push(mc); if (f.hist.length > 5) f.hist.shift();
    var mMed = median(f.hist);
    this.node.classList.remove('tn-dim');
    if (f.x === null || (now - f.lastAt) > 250) {
      f.x = mMed; f.dx = 0; f.t = now;
      this.targetPct = this.visPct = this.mapCents((mMed / 100 - Math.round(mMed / 100)) * 100);
    } else {
      var dt = Math.max(0.005, Math.min(0.1, (now - f.t) / 1000)); f.t = now;
      var dx = (mMed - f.x) / dt;
      var ad = 1 / (1 + 1 / (2 * Math.PI * 1.0 * dt));
      f.dx = ad * dx + (1 - ad) * f.dx;
      var cutoff = 1.8 + 0.035 * Math.abs(f.dx);
      var ax = 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
      f.x = ax * mMed + (1 - ax) * f.x;
    }
    var sm = f.x;
    if (f.holdM !== null && Math.abs(sm - f.holdM) < 0.25) sm = f.holdM;
    f.holdM = sm; f.lastAt = now;
    var smoothM = sm / 100, near = Math.round(smoothM), cents = (smoothM - near) * 100;
    this.targetPct = this.mapCents(cents);
    if (f.ok) { if (Math.abs(cents) > 3.0) f.ok = false; }
    else { if (Math.abs(cents) <= 2.0) f.ok = true; }
    var bestS = 0, bestD = 99, label = '';
    [6,5,4,3,2,1].forEach(function(s){
      var d = Math.abs(smoothM - OPEN_MIDI[s]);
      if (d <= 1.5 && d < bestD) { bestD = d; bestS = s; }
      if (OPEN_MIDI[s] === near) label = 'Cuerda ' + s + ' · ' + noteName(near % 12);
    });
    var v = this.view;
    v.noteName.textContent = noteName(near % 12);
    v.oct.textContent = String(Math.floor(near / 12) - 1);
    v.dir.textContent = f.ok ? '✓ Afinado' : (cents < 0 ? '↑ Sube' : '↓ Baja');
    v.dir.className = 'tn-dir ' + (f.ok ? 'ok' : (cents < 0 ? 'flat' : 'sharp'));
    v.needle.classList.toggle('ok', f.ok);
    v.hz.textContent = (440 * Math.pow(2, (smoothM - 69) / 12)).toFixed(1) + ' Hz';
    var cStr = Math.abs(cents) < 10 ? cents.toFixed(1) : cents.toFixed(0);
    v.cents.textContent = (cents > 0 ? '+' : '') + cStr + ' cents';
    v.str.textContent = label;
    [6,5,4,3,2,1].forEach(function(s){
      v.strNames[s].textContent = noteName(OPEN_MIDI[s] % 12);
      v.strBtns[s].className = 'tn-str' + (s === bestS ? (f.ok && OPEN_MIDI[s] === near ? ' ok' : ' on') : '');
    });
  }
};


return { detectPitch: detectPitch, Tuner: Tuner };
}