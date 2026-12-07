import { beforeEach, describe, expect, it } from "vitest";
import { Voice } from "../src/speech";

/** A stand-in for the browser's speech engine that records what is said and lets a test finish a sentence. */
class FakeSpeech {
  spoken: string[] = [];
  cancelled = 0;
  private current: { text: string; onend: (() => void) | null } | null = null;
  get speaking() {
    return this.current !== null;
  }
  get pending() {
    return false;
  }
  speak(utterance: { text: string; onend: (() => void) | null }) {
    this.spoken.push(utterance.text);
    this.current = utterance;
  }
  cancel() {
    if (this.current) this.cancelled++;
    this.current = null;
  }
  finishSentence() {
    const finished = this.current;
    this.current = null;
    finished?.onend?.();
  }
}

let speech: FakeSpeech;
beforeEach(() => {
  speech = new FakeSpeech();
  (globalThis as any).window = { speechSynthesis: speech };
  (globalThis as any).SpeechSynthesisUtterance = class {
    onend: (() => void) | null = null;
    rate = 1;
    constructor(public text: string) {}
  };
});

describe("the voice", () => {
  it("says an instruction once, however often the guide repeats it", () => {
    const voice = new Voice();
    for (let t = 0; t < 60000; t += 200) {
      voice.say("Pick up Paris, top left.", t, false);
      speech.finishSentence();
    }
    expect(speech.spoken).toEqual(["Pick up Paris, top left."]);
  });

  it("does not cut off a direction with another direction, and spaces them out", () => {
    const voice = new Voice();
    voice.say("Left and up.", 0, true);
    voice.say("Left.", 200, true); // still speaking: not said
    speech.finishSentence();
    voice.say("Left.", 600, true); // quiet, but too soon after the last direction
    voice.say("Left.", 1400, true);
    expect(speech.spoken).toEqual(["Left and up.", "Left."]);
    expect(speech.cancelled).toBe(0);
  });

  it("repeats a direction that still applies only after a few seconds", () => {
    const voice = new Voice();
    voice.say("Left.", 0, true);
    speech.finishSentence();
    voice.say("Left.", 2000, true);
    voice.say("Left.", 4500, true);
    expect(speech.spoken).toEqual(["Left.", "Left."]);
  });

  it("lets a new instruction cut off a direction, but not another instruction", () => {
    const voice = new Voice();
    voice.say("Left.", 0, true);
    voice.say("Yes. Pick up Rome, bottom left.", 300, false);
    expect(speech.spoken.at(-1)).toBe("Yes. Pick up Rome, bottom left.");
    voice.say("Rome goes top right.", 600, false); // the voice is mid-instruction: waits
    expect(speech.spoken.at(-1)).toBe("Yes. Pick up Rome, bottom left.");
    speech.finishSentence();
    voice.say("Rome goes top right.", 2000, false);
    expect(speech.spoken.at(-1)).toBe("Rome goes top right.");
  });

  it("does not say an instruction again just because it follows the 'Yes.' that already contained it", () => {
    const voice = new Voice();
    voice.say("Yes. Pick up Rome, bottom left.", 0, false);
    speech.finishSentence();
    voice.say("Pick up Rome, bottom left.", 400, false);
    expect(speech.spoken).toEqual(["Yes. Pick up Rome, bottom left."]);
  });

  it("says nothing while muted, and the current instruction again once unmuted", () => {
    const voice = new Voice();
    voice.setMuted(true);
    voice.say("Pick up Paris, top left.", 0, false);
    expect(speech.spoken).toEqual([]);
    voice.setMuted(false);
    voice.say("Pick up Paris, top left.", 200, false);
    expect(speech.spoken).toEqual(["Pick up Paris, top left."]);
  });

  it("says an instruction again when the guide comes back to it after a different one", () => {
    const voice = new Voice();
    voice.say("Pick up Paris, top left.", 0, false);
    speech.finishSentence();
    voice.say("No, that is Rome. Put it back, bottom left.", 3000, false);
    speech.finishSentence();
    voice.say("Pick up Paris, top left.", 6000, false);
    expect(speech.spoken).toEqual(["Pick up Paris, top left.", "No, that is Rome. Put it back, bottom left.", "Pick up Paris, top left."]);
  });

  it("does not say an instruction again just because steering directions came in between", () => {
    const voice = new Voice();
    voice.say("Paris goes top right.", 0, false);
    speech.finishSentence();
    voice.say("Left.", 3000, true);
    speech.finishSentence();
    voice.say("Paris goes top right.", 6000, false);
    expect(speech.spoken).toEqual(["Paris goes top right.", "Left."]);
  });

  it("keeps a short-lived 'Yes.' that arrives while an instruction is being said, and says it once the voice is free", () => {
    const voice = new Voice();
    voice.say("Paris goes top right, left of Rome.", 0, false);
    voice.say("Yes. That's 10, 75 to go. Pick up Oslo, bottom left.", 200, false); // busy: kept
    voice.say("Pick up Oslo, bottom left.", 400, false); // the guide's next check, still busy
    speech.finishSentence();
    voice.say("Pick up Oslo, bottom left.", 600, false);
    expect(speech.spoken).toEqual(["Paris goes top right, left of Rome.", "Yes. That's 10, 75 to go. Pick up Oslo, bottom left."]);
  });
});
