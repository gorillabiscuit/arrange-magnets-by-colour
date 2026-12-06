/** A steering direction ("Left.") may be said again after this long if it still applies. */
const MILLISECONDS_BEFORE_REPEATING_A_DIRECTION = 4000;
/** At least this long between two steering directions, so they do not run into each other. */
const MILLISECONDS_BETWEEN_DIRECTIONS = 1200;

/**
 * Speaks the guide's instructions aloud without chattering:
 *
 * - An instruction (such as "Pick up Paris, top left.") is said once. Saying "repeat" brings it back.
 * - A steering direction (such as "Left.") is said only when the voice is quiet, and the same one
 *   is said again only after a few seconds.
 * - Nothing cuts off a sentence halfway, except that a new instruction may cut off a direction,
 *   and a reply to a spoken command is said at once.
 * - While muted it says nothing at all.
 */
export class Voice {
  private muted = false;
  private readonly lastSaidAt = new Map<string, number>();
  private lastDirectionAt = -Infinity;
  private speakingADirection = false;
  private aReplyIsBeingSpoken = false;

  constructor() {
    if (!("speechSynthesis" in window)) throw new Error("This browser cannot speak (no speechSynthesis).");
  }

  get isMuted(): boolean {
    return this.muted;
  }

  /** Stops talking at once and stays quiet until unmuted. */
  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) window.speechSynthesis.cancel();
    // Unmuting forgets what was said, so the current instruction is said straight away.
    else this.lastSaidAt.clear();
  }

  /** Stops whatever is being said now, without muting. */
  stopTalking(): void {
    window.speechSynthesis.cancel();
  }

  /** Speaks a one-off answer to a spoken command straight away. */
  sayNow(sentence: string, nowMilliseconds: number): void {
    if (this.muted) return;
    window.speechSynthesis.cancel();
    this.speak(sentence, nowMilliseconds, false);
    this.aReplyIsBeingSpoken = true;
  }

  say(sentence: string, nowMilliseconds: number, isDirection: boolean): void {
    if (this.muted) return;
    const busy = window.speechSynthesis.speaking || window.speechSynthesis.pending;
    if (this.aReplyIsBeingSpoken) {
      if (busy) return;
      this.aReplyIsBeingSpoken = false;
    }
    const lastSaid = this.lastSaidAt.get(sentence);
    if (isDirection) {
      if (busy) return;
      if (nowMilliseconds - this.lastDirectionAt < MILLISECONDS_BETWEEN_DIRECTIONS) return;
      if (lastSaid !== undefined && nowMilliseconds - lastSaid < MILLISECONDS_BEFORE_REPEATING_A_DIRECTION) return;
      this.lastDirectionAt = nowMilliseconds;
      this.speak(sentence, nowMilliseconds, true);
      return;
    }
    // "Yes. Pick up Rome." is followed by "Pick up Rome."; that is the same instruction, already said.
    const alreadySaid = lastSaid !== undefined || [...this.lastSaidAt.keys()].some((said) => said.endsWith(` ${sentence}`));
    if (alreadySaid) return;
    if (busy && !this.speakingADirection) return; // tried again on the next check, once the voice is quiet
    if (busy) window.speechSynthesis.cancel();
    this.speak(sentence, nowMilliseconds, false);
  }

  private speak(sentence: string, nowMilliseconds: number, isDirection: boolean): void {
    const utterance = new SpeechSynthesisUtterance(sentence);
    utterance.rate = 1.1;
    this.speakingADirection = isDirection;
    utterance.onend = () => (this.speakingADirection = false);
    window.speechSynthesis.speak(utterance);
    this.lastSaidAt.set(sentence, nowMilliseconds);
  }
}
