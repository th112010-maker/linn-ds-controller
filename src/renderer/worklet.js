// 在音訊執行緒把聲音轉成 24 位元 PCM，每 256 個取樣（約 5 毫秒）交出一段；段落越短，送到 LINN 的延遲越低。
const BYTES = 256 * 2 * 3;
class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.reset(); }
  reset() { this.out = new Uint8Array(BYTES); this.at = 0; }
  process([input]) {
    const left = input[0];
    const right = input[1] || left;
    for (let i = 0; i < 128; i++) {
      for (const side of [left, right]) {
        const v = side ? Math.round(Math.max(-1, Math.min(1, side[i])) * 8388607) : 0;
        this.out[this.at++] = v;
        this.out[this.at++] = v >> 8;
        this.out[this.at++] = v >> 16;
      }
      if (this.at === BYTES) { this.port.postMessage(this.out.buffer, [this.out.buffer]); this.reset(); }
    }
    return true;
  }
}
registerProcessor('tap', Tap);
