/** A steering direction ("Left.") may be said again after this long if it still applies. */
const MILLISECONDS_BEFORE_REPEATING_A_DIRECTION = 4000;
/** At least this long between two steering directions, so they do not run into each other. */
const MILLISECONDS_BETWEEN_DIRECTIONS = 1200;

/**
 * Speaks the guide's instructions aloud without chattering:
 *
 * - An instruction (such as "Pick up Paris, top left.") is said when it becomes the instruction,
 *   and not again while it stays the instruction; steering directions in between do not count as
 *   a change. When the guide moves on and later comes back to the same instruction, it is said
 *   again. Saying "repeat" brings it back at any time.
 * - An instruction that arrives while the voice is busy is kept and said as soon as the voice is
 *   free, so a short-lived "Yes. Pick up Rome." is not lost.
 * - A steering direction (such as "Left.") is said only when the voice is quiet and no
 *   instruction is waiting, and the same one again only after a few seconds.
 * - Nothing cuts off a sentence halfway, except that a new instruction may cut off a direction,
 *   and a reply to a spoken command is said at once.
 * - While muted it says nothing at all.
 */
export class Voice {
  private muted = false;
  /** The instruction the guide is giving now (directions aside). */
  private currentInstruction: string | null = null;
  /** An instruction that still has to be said. */
  private owed: string | null = null;
  private readonly directionLastSaidAt = new Map<string, number>();
  private lastDirectionAt = -Infinity;
  private speakingADirection = false;
  private aReplyIsBeingSpoken = false;

  constructor() {
    if (!("speechSynthesis" in window)) throw new Error("This browser cannot speak (no speechSynthesis).");
  }

  get isMuted(): boolean {
    return this.muted;
  }

  /** Stops talking at once and stays quiet until unmuted; unmuting says the current instruction. */
  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) window.speechSynthesis.cancel();
    else this.owed = this.currentInstruction;
  }

  /** Stops whatever is being said now, without muting. */
  stopTalking(): void {
    window.speechSynthesis.cancel();
  }

  /** Speaks a one-off answer to a spoken command straight away. */
  sayNow(sentence: string, _nowMilliseconds: number): void {
    if (this.muted) return;
    window.speechSynthesis.cancel();
    this.speak(sentence, false);
    this.aReplyIsBeingSpoken = true;
  }

  say(sentence: string, nowMilliseconds: number, isDirection: boolean): void {
    if (!isDirection) this.noteInstruction(sentence);
    if (this.muted) return;
    const busy = window.speechSynthesis.speaking || window.speechSynthesis.pending;
    if (this.aReplyIsBeingSpoken) {
      if (busy) return;
      this.aReplyIsBeingSpoken = false;
    }
    if (this.owed) {
      if (busy && !this.speakingADirection) return; // said once the voice is free
      if (busy) window.speechSynthesis.cancel();
      this.speak(this.owed, false);
      this.owed = null;
      return;
    }
    if (!isDirection || busy) return;
    if (nowMilliseconds - this.lastDirectionAt < MILLISECONDS_BETWEEN_DIRECTIONS) return;
    const lastSaid = this.directionLastSaidAt.get(sentence);
    if (lastSaid !== undefined && nowMilliseconds - lastSaid < MILLISECONDS_BEFORE_REPEATING_A_DIRECTION) return;
    this.lastDirectionAt = nowMilliseconds;
    this.directionLastSaidAt.set(sentence, nowMilliseconds);
    this.speak(sentence, true);
  }

  private noteInstruction(sentence: string): void {
    if (sentence === this.currentInstruction) return;
    // "Yes. Pick up Rome." is followed by "Pick up Rome."; that is the same instruction, already given.
    if (this.currentInstruction?.endsWith(` ${sentence}`)) return;
    this.currentInstruction = sentence;
    this.owed = sentence;
  }

  private speak(sentence: string, isDirection: boolean): void {
    const utterance = new SpeechSynthesisUtterance(sentence);
    utterance.rate = 1.1;
    this.speakingADirection = isDirection;
    utterance.onend = () => (this.speakingADirection = false);
    window.speechSynthesis.speak(utterance);
  }
}
