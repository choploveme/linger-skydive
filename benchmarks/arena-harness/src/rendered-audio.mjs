/**
 * Installed in each Chromium frame by Playwright. No closures or imports.
 * Tap the rendered Web Audio mix, downstream of scheduling, gains and stops.
 * Browser speech synthesis and standalone media elements are outside this mix.
 */
export function installRenderedAudioCapture() {
  const g = globalThis;
  const cues = (g.__skydiveSpokenCues = []);
  const stats = (g.__skydiveAudioStats = {
    blocks: 0,
    failures: 0,
    dropped: 0,
  });
  const proto = g.AudioNode?.prototype;
  if (!proto) {
    stats.failures++;
    return;
  }
  const connect = proto.connect;
  const disconnect = proto.disconnect;
  const taps = new WeakMap();
  let seq = 0;

  function createTap(ctx) {
    const mix = ctx.createGain();
    // A silent, parallel branch leaves the original destination audible.
    const monitor = ctx.createScriptProcessor(2048, 1, 1);
    connect.call(mix, monitor);
    connect.call(monitor, ctx.destination);
    connect.call(mix, ctx.destination);
    let samples = [];
    let silence = 0;
    let onsetPerfMs = 0;
    let lastSound = 0;
    monitor.onaudioprocess = ({ inputBuffer }) => {
      // The processor receives only rendered blocks. Never inspect a source
      // buffer or ask a page what it plans to say.
      const input = inputBuffer.getChannelData(0);
      stats.blocks++;
      let peak = 0;
      for (const value of input) peak = Math.max(peak, Math.abs(value));
      const audible = peak > 0.001;
      if (!audible && !samples.length) return;
      if (!samples.length) {
        onsetPerfMs = Math.round(
          performance.now() - (input.length * 1000) / ctx.sampleRate,
        );
      }
      silence = audible ? 0 : silence + input.length;
      for (const value of input) samples.push(value);
      if (audible) lastSound = samples.length;
      // Bound continuous sounds and flush speech on a short quiet interval.
      if (
        silence < ctx.sampleRate * 0.12 &&
        samples.length < ctx.sampleRate * 2
      )
        return;
      const length = Math.round((lastSound * 24000) / ctx.sampleRate);
      const pcm = new DataView(new ArrayBuffer(length * 2));
      for (let i = 0; i < length; i++) {
        const x = samples[Math.floor((i * ctx.sampleRate) / 24000)] ?? 0;
        pcm.setInt16(
          i * 2,
          Math.round(Math.max(-1, Math.min(1, x)) * 32767),
          true,
        );
      }
      samples = [];
      lastSound = 0;
      silence = 0;
      if (!length) return;
      let binary = "";
      const bytes = new Uint8Array(pcm.buffer);
      for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      }
      if (cues.length >= 32) {
        cues.shift();
        stats.dropped++;
      }
      cues.push({
        seq: ++seq,
        onsetPerfMs,
        text: "__pcm16_24k_b64__:" + g.btoa(binary),
      });
    };
    return mix;
  }

  proto.connect = function (...args) {
    const dest = args[0];
    if (
      dest !== this.context.destination ||
      !this.context.createScriptProcessor
    ) {
      return connect.apply(this, args);
    }
    if (!taps.has(dest)) {
      try {
        taps.set(dest, createTap(this.context));
      } catch {
        stats.failures++;
        taps.set(dest, dest);
      }
    }
    args[0] = taps.get(dest);
    connect.apply(this, args);
    return dest;
  };
  proto.disconnect = function (...args) {
    if (taps.has(args[0])) args[0] = taps.get(args[0]);
    return disconnect.apply(this, args);
  };
}
