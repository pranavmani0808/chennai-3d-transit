import { current, say, tr, type Lang } from "./lang.ts";

/** Reads things aloud with the voices already on the device. Silent until the person asks. */
class Voice {
  on = false;
  private readonly synth = "speechSynthesis" in window ? window.speechSynthesis : null;

  get works(): boolean {
    return !!this.synth;
  }

  /** Some browsers list their voices late, so tell the panel when they arrive. */
  onChange(run: () => void): void {
    this.synth?.addEventListener?.("voiceschanged", run);
  }

  private pick(l: Lang): SpeechSynthesisVoice | undefined {
    const all = this.synth?.getVoices() ?? [];
    // Android writes ta_IN where others write ta-IN.
    const fits = all.filter((v) => new RegExp(`^${l}([-_]|$)`, "i").test(v.lang));
    return fits.find((v) => /[-_]IN$/i.test(v.lang)) ?? fits.find((v) => v.default) ?? fits[0];
  }

  /** The language it can speak in: Tamil only where the device has a Tamil voice. */
  get lang(): Lang {
    return current() === "ta" && this.pick("ta") ? "ta" : "en";
  }

  /** Anything the person should know about the voice, or nothing. */
  get problem(): string {
    if (!this.synth) return tr("This browser can't speak.");
    return current() === "ta" && this.lang !== "ta" ? tr("This device has no Tamil voice, so it will speak in English.") : "";
  }

  speak(words: string): void {
    if (!this.synth) return;
    const l = this.lang;
    const u = new SpeechSynthesisUtterance(words);
    u.lang = l === "ta" ? "ta-IN" : "en-IN";
    const v = this.pick(l);
    if (v) u.voice = v;
    u.rate = 0.95;
    // Never talk over an older message.
    this.synth.cancel();
    this.synth.speak(u);
  }

  stop(): void {
    this.synth?.cancel();
  }

  /** A sentence in the language that will be spoken. */
  words(en: string, fill?: Record<string, string | number>): string {
    return say(this.lang, en, fill);
  }
}

export const voice = new Voice();
