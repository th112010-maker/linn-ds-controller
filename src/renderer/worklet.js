// 在音訊執行緒把聲音轉成 16 位元 PCM，每 20 毫秒交出一段。
const SAMPLES = 48000 * 0.02 * 2;
class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.reset(); }
  reset() { this.out = new Int16Array(SAMPLES); this.at = 0; }
  process([input]) {
    const left = input[0];
    const right = input[1] || left;
    for (let i = 0; i < 128; i++) {
      for (const side of [left, right]) this.out[this.at++] = side ? Math.max(-1, Math.min(1, side[i])) * 32767 : 0;
      if (this.at === SAMPLES) { this.port.postMessage(this.out.buffer, [this.out.buffer]); this.reset(); }
    }
    return true;
  }
}
registerProcessor('tap', Tap);
