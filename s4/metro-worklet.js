// Metrónomo que cuenta los clics dentro del hilo de audio: no depende de los temporizadores de la página,
// que Android frena cuando la app pasa a segundo plano.
class Clic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false; this.bpm = 100; this.frame = 0; this.next = 0; this.count = 0; this.burst = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'start') { this.on = true; this.bpm = m.bpm; this.next = this.frame; this.count = 0; }
      if (m.type === 'stop') this.on = false;
      if (m.type === 'ask') this.port.postMessage({ type: 'count', count: this.count, frame: this.frame });
    };
  }
  process(inputs, outputs) {
    const out = outputs[0][0];
    const per = Math.round(sampleRate * 60 / this.bpm);
    const len = Math.round(sampleRate * 0.03);
    for (let i = 0; i < out.length; i++) {
      const f = this.frame + i;
      if (this.on && f >= this.next) { this.burst = len; this.next += per; this.count++; }
      if (this.burst > 0) { const k = len - this.burst; out[i] = 0.5 * Math.sin(2 * Math.PI * 1000 * k / sampleRate) * (this.burst / len); this.burst--; }
      else out[i] = 0;
    }
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    this.frame += out.length;
    return true;
  }
}
registerProcessor('clic', Clic);
