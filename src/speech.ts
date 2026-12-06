/**
 * Speaks instructions aloud. The same sentence is not repeated until `repeatAfterMilliseconds`
 * has passed, so a steady instruction is a reminder, not a nag. A new sentence interrupts the old one.
 * While muted it says nothing at all.
 */
export class Voice {
  private muted = false;
  private lastSentence = "";
  private lastSpokenAt = 0;
  private aReplyIsBeingSpoken = false;

  constructor(private readonly repeatAfterMilliseconds: number) {
    if (!("speechSynthesis" in window)) throw new Error("This browser cannot speak (no speechSynthesis).");
  }

  get isMuted(): boolean {
    return this.muted;
  }

  /** Stops talking at once and stays quiet until unmuted. */
  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) window.speechSynthesis.cancel();
    // Unmuting forgets the last sentence, so the current instruction is said straight away.
    else this.lastSentence = "";
  }

  /** Stops whatever is being said now, without muting. */
  stopTalking(): void {
    window.speechSynthesis.cancel();
  }

  /** Speaks a one-off answer straight away. The standing instruction waits until it has been said. */
  sayNow(sentence: string, nowMilliseconds: number): void {
    if (this.muted) return;
    window.speechSynthesis.cancel();
    this.speak(sentence, nowMilliseconds);
    this.aReplyIsBeingSpoken = true;
  }

  say(sentence: string, nowMilliseconds: number): void {
    if (this.muted) return;
    if (this.aReplyIsBeingSpoken) {
      if (window.speechSynthesis.speaking || window.speechSynthesis.pending) return;
      this.aReplyIsBeingSpoken = false;
    }
    // "Yes. Pick up the red one." is followed by "Pick up the red one."; that is the same instruction, already spoken.
    const isRepeat = this.lastSentence.endsWith(sentence);
    if (isRepeat && nowMilliseconds - this.lastSpokenAt < this.repeatAfterMilliseconds) return;
    if (!isRepeat) window.speechSynthesis.cancel();
    else if (window.speechSynthesis.speaking) return;
    this.speak(sentence, nowMilliseconds);
  }

  private speak(sentence: string, nowMilliseconds: number): void {
    const utterance = new SpeechSynthesisUtterance(sentence);
    utterance.rate = 1.1;
    window.speechSynthesis.speak(utterance);
    this.lastSentence = sentence;
    this.lastSpokenAt = nowMilliseconds;
  }
}
