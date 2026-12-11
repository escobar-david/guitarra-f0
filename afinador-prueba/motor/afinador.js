// Motor del afinador (S6). Recibe audio en bloques de cualquier tamaño (un AudioWorklet entrega 128 muestras)
// y cada SALTO muestras entrega una lectura.
// E2: filtros propios, puerta de ruido adaptativa, detector de ataque y seguimiento de la nota.

import { Biquad, Cadena } from './filtros.js?v=mxieh64y';
import { DetectorGrueso,                } from './grueso.js?v=mxieh64y';

/** Un estado del camino: una nota candidata del último cuadro y lo que cuesta el mejor camino que termina en ella. */
                                                         

                          
                                                               
                                                                                              
                                                                                                  
                                                                       
                                                            
 

                           
                                                    
                                                              
                                                                   
                                                            
                                                                      
                                                                                                                                    
                                                                                                                                 
                                                                                                                             
                                                                                                                
                                                                                                    
                                                                                                                           
                                                                                                                                                  
 

const POR_DEFECTO           = { salto: 512, ventana: 3072, sobrePiso: 10, cierre: 5, ranuras: [50, 60], camino: true, costoEmision: 8, costoSalto: 12, pesoArmonicos: 0.15, pisoCandidatas: 0.5, saltoAtaque: 0.3, bonoOctava: 0 };
const midiDe = (f        ) => 69 + 12 * Math.log2(f / 440);
const db = (x        ) => Math.pow(10, x / 20);

export class Afinador {
           sr        ;          op          ;
           cadena        ;          grueso                ;
           anillo              ; escritas = 0; pendientes = 0;
           ventana              ;
  // puerta adaptativa
  piso = -1; abierta = false;
  // ataque: energía de los últimos saltos
           energias           = []; ultimoAtaque = -1;
  // nota que se sigue y filtro de la aguja
  nota                = null; aceptadaEn = -1; hist           = []; cand           = [];
  x                = null; dx = 0; tx = 0; mostrado                = null;
  // E3: caminos vivos (uno por candidata del último cuadro con nota) y cuándo fue ese cuadro
  estados           = []; estadosEn = -1; ultimoPuntaje                                    = null;

  constructor(sr        , op                    = {}) {
    this.sr = sr; this.op = { ...POR_DEFECTO, ...op };
    // pasaaltos Butterworth de 4º orden en 55 Hz (deja pasar drop C, 65 Hz) + ranuras de zumbido + pasabajos 1500 Hz
    const et = [Biquad.pasaaltos(sr, 55, 0.5412), Biquad.pasaaltos(sr, 55, 1.3066)];
    for (const f of this.op.ranuras) et.push(Biquad.ranura(sr, f, 8));
    et.push(Biquad.pasabajos(sr, 1500, 0.7071));
    this.cadena = new Cadena(et);
    this.grueso = new DetectorGrueso(sr, this.op.ventana);
    this.anillo = new Float64Array(this.op.ventana);
    this.ventana = new Float64Array(this.op.ventana);
  }

  /** Mete audio y devuelve las lecturas que se completaron. */
  empujar(bloque                             )            {
    const out            = [], L = this.anillo.length;
    for (let i = 0; i < bloque.length; i++) {
      this.anillo[this.escritas % L] = this.cadena.paso(bloque[i]);
      this.escritas++; this.pendientes++;
      if (this.pendientes >= this.op.salto && this.escritas >= L) { this.pendientes = 0; out.push(this.leer()); }
    }
    return out;
  }

          leer()          {
    const { sr, op } = this, L = this.anillo.length, t = this.escritas / sr, ahora = t * 1000;
    const ini = this.escritas % L;
    for (let i = 0; i < L; i++) this.ventana[i] = this.anillo[(ini + i) % L];

    // energía de la ventana completa (para la puerta) y del último salto (para el ataque)
    let s = 0; for (let i = 0; i < L; i++) s += this.ventana[i] * this.ventana[i];
    const rms = Math.sqrt(s / L);
    let sc = 0; for (let i = L - op.salto; i < L; i++) sc += this.ventana[i] * this.ventana[i];
    const corto = Math.sqrt(sc / op.salto);

    // puerta adaptativa: el piso de ruido parte bajo y se aprende cuando no hay nota (puerta cerrada, o abierta sin sonido afinado)
    const minimo = 2e-4;
    if (this.piso < 0) this.piso = minimo;
    const abrir = Math.max(minimo, this.piso * db(op.sobrePiso)), cerrar = Math.max(minimo, this.piso * db(op.cierre));
    if (!this.abierta && rms > abrir) this.abierta = true;
    else if (this.abierta && rms < cerrar) this.abierta = false;
    const aprender = (subida        ) => {
      const tau = rms > this.piso ? subida : 0.15; // sube lento, baja rápido
      this.piso += (rms - this.piso) * (1 - Math.exp(-op.salto / (tau * sr)));
    };
    if (!this.abierta) aprender(2.0);

    // ataque: la energía del último salto sube al doble de lo que venía y supera la puerta
    const previo = this.energias.length ? this.energias.reduce((a, b) => a + b, 0) / this.energias.length : 0;
    this.energias.push(corto); if (this.energias.length > 4) this.energias.shift();
    const ataque = corto > 2 * previo && corto > abrir && (this.ultimoAtaque < 0 || ahora - this.ultimoAtaque > 80);
    if (ataque) { this.ultimoAtaque = ahora; this.reiniciarAguja(); }

    let crudo                = null;
    if (this.abierta && op.camino) {
      const c = this.grueso.candidatos(this.ventana, op.pisoCandidatas);
      if (!c || c.gmax < 0.5) aprender(0.6); // puerta abierta pero sin nota: es ruido, el piso sube
      const lista = c ? c.lista.filter((k) => k.freq >= 60 && k.freq <= 1400) : [];
      if (c && lista.length) {
        const e = this.avanzarCamino(lista, ataque, ahora);
        // la periodicidad del cuadro (la mejor candidata) dice si hay nota; el camino dice cuál
        const misma = this.nota !== null && Math.abs(e.m - this.nota) <= 1.5;
        if (c.gmax >= (misma ? 0.6 : 0.74)) { crudo = e.m; this.aceptar(e.m, ahora); }
      }
    } else if (this.abierta) {
      const g = this.grueso.detectar(this.ventana);
      if (!g || g.claridad < 0.5) aprender(0.6); // puerta abierta pero sin nota: es ruido, el piso sube
      if (g && g.freq >= 60 && g.freq <= 1400) {
        const m = midiDe(g.freq);
        // claridad con histéresis: para seguir la misma nota basta 0,6; para una nota nueva, 0,74
        const misma = this.nota !== null && Math.abs(m - this.nota) <= 1.5;
        if (g.claridad >= (misma ? 0.6 : 0.74)) { crudo = m; this.aceptar(m, ahora); }
      }
    }
    const visible = this.aceptadaEn >= 0 && ahora - this.aceptadaEn <= 240;
    return { t, midi: visible ? this.mostrado : null, crudo, ataque, puerta: this.abierta };
  }

  /**
   * E3: seguimiento como pYIN, pero en vivo (sin mirar el futuro). Cada candidata del cuadro hereda el camino
   * más barato de las del cuadro anterior: moverse poco es casi gratis, saltar una octava sin pulsar la cuerda es caro,
   * y elegir una candidata más débil que la mejor del cuadro cuesta según la diferencia. Se muestra la candidata
   * con el camino más barato. Así, una octava que gana un solo cuadro no alcanza a dar vuelta la nota.
   */
          avanzarCamino(lista             , ataque         , ahora        )         {
    const { costoEmision, pesoArmonicos: a } = this.op;
    let vmax = 1e-9, fmin = Infinity; for (const k of lista) { if (k.v > vmax) vmax = k.v; if (k.freq < fmin) fmin = k.freq; }
    const b = this.op.bonoOctava;
    // con bono, la periodicidad cuenta relativa al mejor pico del cuadro; sin bono, como en la E2 (puntaje del detector)
    const puntaje = b > 0 ? (k           ) => (1 - a) * (k.v / vmax) + a * k.h + b * Math.log2(k.freq / fmin) : (k           ) => (1 - a) * k.v + a * k.h;
    this.ultimoPuntaje = puntaje;
    let smax = -1; for (const k of lista) if (puntaje(k) > smax) smax = puntaje(k);
    const nuevo = !this.estados.length || ahora - this.estadosEn > 300 || (ataque && this.op.saltoAtaque === 0);
    const costoSalto = this.op.costoSalto * (ataque ? this.op.saltoAtaque : 1);
    const sig           = [];
    for (const k of lista) {
      const m = midiDe(k.freq);
      let previo = 0;
      if (!nuevo) {
        previo = Infinity;
        for (const p of this.estados) {
          const d = Math.abs(m - p.m), salto = d <= 1 ? 0.4 * d : costoSalto + 0.1 * d * (ataque ? this.op.saltoAtaque : 1);
          if (p.costo + salto < previo) previo = p.costo + salto;
        }
      }
      sig.push({ m, v: k.v, costo: previo + costoEmision * (smax - puntaje(k)) });
    }
    let mejor = sig[0]; for (const e of sig) if (e.costo < mejor.costo) mejor = e;
    for (const e of sig) e.costo -= mejor.costo; // solo importan las diferencias
    this.estados = sig; this.estadosEn = ahora;
    return mejor;
  }

          reiniciarAguja()       { this.hist = []; this.cand = []; this.x = null; }

          aceptar(m        , ahora        )       {
    const recienPulsada = this.ultimoAtaque >= 0 && ahora - this.ultimoAtaque < 60;
    const perdida = ahora - this.aceptadaEn > 300;
    if (this.nota === null || recienPulsada || perdida) {
      this.nota = m; this.cand = [];
    } else if (Math.abs(m - (this.mostrado ?? this.nota)) > 1.5) {
      // salto grande sin ataque: pide varias lecturas seguidas que coincidan; más si parece octava o quinta
      const d = Math.abs(m - this.nota) % 12, parecido = Math.min(d, 12 - d) < 0.6 || Math.abs(d - 7) < 0.6;
      if (!this.cand.length || Math.abs(m - this.cand[this.cand.length - 1]) < 0.6) this.cand.push(m); else this.cand = [m];
      if (this.cand.length < (parecido ? 8 : 3)) return;
      this.hist = this.cand.slice(-5); this.cand = []; this.x = null;
    } else this.cand = [];
    this.nota = m;
    if (ahora - this.aceptadaEn > 250) this.hist = [];
    this.hist.push(m); if (this.hist.length > 5) this.hist.shift();
    const med = [...this.hist].sort((a, b) => a - b)[this.hist.length >> 1];
    // One-Euro calmado, igual que la F0 (por ahora; la E3 lo cambia)
    if (this.x === null || ahora - this.aceptadaEn > 250) { this.x = med; this.dx = 0; this.tx = ahora; }
    else {
      const dt = Math.max(0.005, Math.min(0.1, (ahora - this.tx) / 1000)); this.tx = ahora;
      const dx = (med - this.x) / dt, ad = 1 / (1 + 1 / (2 * Math.PI * 1.0 * dt));
      this.dx = ad * dx + (1 - ad) * this.dx;
      const corte = 1.8 + 0.035 * Math.abs(this.dx * 100), ax = 1 / (1 + 1 / (2 * Math.PI * corte * dt));
      this.x = ax * med + (1 - ax) * this.x;
    }
    let sm = this.x;
    if (this.mostrado !== null && Math.abs(sm - this.mostrado) < 0.0025) sm = this.mostrado;
    this.mostrado = sm; this.aceptadaEn = ahora;
  }
}
