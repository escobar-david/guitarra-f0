// Filtros de segundo orden que procesan muestra a muestra (para usar dentro de un AudioWorklet).

export class Biquad {
  b0 = 1; b1 = 0; b2 = 0; a1 = 0; a2 = 0;
  x1 = 0; x2 = 0; y1 = 0; y2 = 0;

  static pasaaltos(sr        , f        , q        )         {
    const w = 2 * Math.PI * f / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al, k = new Biquad();
    k.b0 = (1 + c) / 2 / a0; k.b1 = -(1 + c) / a0; k.b2 = (1 + c) / 2 / a0; k.a1 = -2 * c / a0; k.a2 = (1 - al) / a0;
    return k;
  }
  static pasabajos(sr        , f        , q        )         {
    const w = 2 * Math.PI * f / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al, k = new Biquad();
    k.b0 = (1 - c) / 2 / a0; k.b1 = (1 - c) / a0; k.b2 = (1 - c) / 2 / a0; k.a1 = -2 * c / a0; k.a2 = (1 - al) / a0;
    return k;
  }
  /** Ranura angosta: quita una sola frecuencia (el zumbido de la red). */
  static ranura(sr        , f        , q        )         {
    const w = 2 * Math.PI * f / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al, k = new Biquad();
    k.b0 = 1 / a0; k.b1 = -2 * c / a0; k.b2 = 1 / a0; k.a1 = -2 * c / a0; k.a2 = (1 - al) / a0;
    return k;
  }
  paso(x        )         {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

/** Cadena de filtros en serie. */
export class Cadena {
  etapas          ;
  constructor(etapas          ) { this.etapas = etapas; }
  paso(x        )         { for (const e of this.etapas) x = e.paso(x); return x; }
}
