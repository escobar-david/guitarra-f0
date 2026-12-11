// Toma el audio del micrófono en el hilo de audio y lo manda en bloques de 512 muestras al Worker de los motores.
class Tomar extends AudioWorkletProcessor {
  constructor() {
    super();
    this.puerto = null; this.buf = new Float32Array(512); this.n = 0;
    this.port.onmessage = (e) => { if (e.ports && e.ports[0]) this.puerto = e.ports[0]; };
  }
  process(inputs) {
    const c = inputs[0] && inputs[0][0];
    if (c && this.puerto) {
      for (let i = 0; i < c.length; i++) {
        this.buf[this.n++] = c[i];
        if (this.n === this.buf.length) { const b = this.buf; this.puerto.postMessage(b, [b.buffer]); this.buf = new Float32Array(512); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor('tomar', Tomar);
