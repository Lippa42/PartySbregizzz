// Microfono nel PC: voce -> filtro passa-alto -> secco + eco + riverbero -> uscita.
export class Mic {
  constructor(ctx) {
    this.ctx = ctx;
    this.stream = null;
    this.src = null;
    const c = ctx;
    this.input = c.createGain();
    this.hp = c.createBiquadFilter(); this.hp.type = 'highpass'; this.hp.frequency.value = 110;
    this.comp = c.createDynamicsCompressor();
    this.comp.threshold.value = -20; this.comp.ratio.value = 3; this.comp.attack.value = 0.005; this.comp.release.value = 0.15;
    this.out = c.createGain();
    this.dry = c.createGain();
    this.delay = c.createDelay(1.0); this.delay.delayTime.value = 0.27;
    this.fb = c.createGain();
    this.echoWet = c.createGain();
    this.conv = c.createConvolver(); this.conv.buffer = this._impulse(2.4, 2.8);
    this.revWet = c.createGain();
    this.analyser = c.createAnalyser(); this.analyser.fftSize = 1024;
    this.buf = new Float32Array(this.analyser.fftSize);

    this.input.connect(this.hp).connect(this.comp);
    this.comp.connect(this.dry).connect(this.out);
    this.comp.connect(this.delay); this.delay.connect(this.fb).connect(this.delay); this.delay.connect(this.echoWet).connect(this.out);
    this.comp.connect(this.conv).connect(this.revWet).connect(this.out);
    this.input.connect(this.analyser);
    this.out.connect(c.destination);
    this.setVolume(1); this.setEcho(0.25); this.setReverb(0.35);
  }

  _impulse(seconds, decay) {
    const rate = this.ctx.sampleRate, len = Math.floor(rate * seconds);
    const b = this.ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return b;
  }

  async devices() {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === 'audioinput');
  }

  get on() { return !!this.stream; }

  async start(deviceId) {
    this.stop();
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        latency: 0, channelCount: 1,
      },
    });
    this.src = this.ctx.createMediaStreamSource(this.stream);
    this.src.connect(this.input);
  }

  stop() {
    if (this.src) { this.src.disconnect(); this.src = null; }
    if (this.stream) { this.stream.getTracks().forEach((t) => t.stop()); this.stream = null; }
  }

  setVolume(v) { this.input.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02); }
  setEcho(v) {
    this.fb.gain.setTargetAtTime(v * 0.5, this.ctx.currentTime, 0.02);
    this.echoWet.gain.setTargetAtTime(v * 0.55, this.ctx.currentTime, 0.02);
  }
  setReverb(v) {
    this.revWet.gain.setTargetAtTime(v * 0.9, this.ctx.currentTime, 0.02);
    this.dry.gain.setTargetAtTime(1 - v * 0.25, this.ctx.currentTime, 0.02);
  }
  level() {
    if (!this.stream) return 0;
    this.analyser.getFloatTimeDomainData(this.buf);
    let s = 0;
    for (const x of this.buf) s += x * x;
    return Math.min(1, Math.sqrt(s / this.buf.length) * 4);
  }
}
