import { describe, expect, it } from "vitest";
import { Rect } from "../src/geometry";
import { Guide, GuidedMagnet, GuideOutput } from "../src/guide";
import { DOOR_HEIGHT, DOOR_WIDTH, drawDoor, Hand, handPointsOver, PictureMagnet } from "./door_pictures";
import { SPOKEN_COMMANDS } from "../src/voice_commands";

const at = (x: number, y: number): Rect => ({ x, y, width: 40, height: 40 });

/** Three magnets: Paris and Rome still have to move to free spots; Oslo is already where it belongs. */
function threeMagnets(): GuidedMagnet[] {
  return [
    { id: "paris", name: "Paris", colourName: "red", current: at(20, 20), target: at(300, 100), scannedAt: at(20, 20) },
    { id: "rome", name: "Rome", colourName: "blue", current: at(20, 500), target: at(300, 300), scannedAt: at(20, 500) },
    { id: "oslo", name: "Oslo", colourName: "green", current: at(200, 500), target: at(200, 500), scannedAt: at(200, 500) },
  ];
}

const LOOKS: Record<string, PictureMagnet> = {
  paris: { pattern: 1 },
  rome: { pattern: 2 },
  oslo: { pattern: 3 },
};

/** Drives a guide the way the page does: a few camera pictures per second. */
class Session {
  readonly magnets = threeMagnets();
  readonly guide: Guide;
  /** Where the magnets physically are. Leave one out to "hold it in your hand". */
  onTheDoor: Map<string, Rect>;
  /** Hands in view, drawn on the picture and reported by the hand tracker. */
  hands: Hand[] = [];
  /** The camera's exposure: 1 is as at the scan, 1.2 is a fifth brighter. */
  exposure = 1;
  readonly looks: Record<string, PictureMagnet> = { ...LOOKS };
  private clock = 0;

  /** @param changeLayout adjusts the magnets before the guide starts planning. */
  constructor(changeLayout: (magnets: GuidedMagnet[]) => void = () => {}, looks: Record<string, PictureMagnet> = {}) {
    changeLayout(this.magnets); // may add magnets and their looks, so the looks are copied after
    Object.assign(this.looks, looks);
    this.onTheDoor = new Map(this.magnets.map((magnet) => [magnet.id, magnet.current]));
    this.guide = new Guide(this.magnets, DOOR_WIDTH, DOOR_HEIGHT, this.picture());
  }

  picture(): ImageData {
    const placed = [...this.onTheDoor].map(([id, rect]) => ({ look: this.looks[id], at: rect }));
    return drawDoor(placed, { exposure: this.exposure, hands: this.hands });
  }

  look(times = 3): GuideOutput {
    let output!: GuideOutput;
    for (let i = 0; i < times; i++) {
      this.clock += 200;
      const hands = this.hands.map((hand) => handPointsOver(hand.covers));
      output = this.guide.step({ picture: this.picture(), hands, nowMilliseconds: this.clock });
    }
    return output;
  }
}

/**
 * What the speech recogniser would make of a sentence the app says: words it knows from the
 * command phrases stay, and every other stretch of words becomes one "[unk]".
 */
function asTheRecogniserHearsIt(sentence: string): string {
  const known = new Set(SPOKEN_COMMANDS.flatMap((entry) => entry.phrase.split(" ")));
  return sentence
    .toLowerCase()
    .replace(/[^a-z' ]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => (known.has(word) ? word : "[unk]"))
    .filter((word, i, words) => !(word === "[unk]" && words[i - 1] === "[unk]"))
    .join(" ");
}

describe("the guide", () => {
  it("suggests a magnet, says where it goes once lifted, and says yes when it is put on its spot", () => {
    const session = new Session();
    expect(session.look().instruction).toBe("Pick up Paris, top left.");
    session.onTheDoor.delete("paris");
    expect(session.look().instruction).toBe("Paris goes top right.");
    session.onTheDoor.set("paris", at(300, 100));
    expect(session.look(2).instruction).toMatch(/^Yes\. Pick up Rome/); // believed on the second look in a row
    expect(session.look().placedCount).toBe(2);
  });

  it("corrects a magnet that is put down beside its spot", () => {
    const session = new Session();
    session.look();
    session.onTheDoor.delete("paris");
    session.look();
    session.onTheDoor.set("paris", at(340, 100)); // 40 pixels too far right
    expect(session.look().instruction).toBe("Not quite. Move it left.");
  });

  it("goes along when the user lifts a different magnet that still has to move", () => {
    const session = new Session();
    expect(session.look().instruction).toMatch(/Paris/);
    session.onTheDoor.delete("rome");
    const output = session.look();
    expect(output.instruction).toMatch(/^Rome goes /);
    expect(output.putDownAt).toEqual(at(300, 300));
  });

  it("asks for a magnet that is already in place to be put back, then carries on", () => {
    const session = new Session();
    session.look();
    session.onTheDoor.delete("oslo");
    expect(session.look().instruction).toBe("Oslo is already in place. Put it back, bottom centre.");
    session.onTheDoor.set("oslo", at(200, 500));
    expect(session.look().instruction).toMatch(/^Pick up /);
  });

  it("asks for a magnet whose spot is still taken to be put back for now", () => {
    // Rome's spot is where Paris sits now.
    const session = new Session((magnets) => (magnets[1].target = at(20, 20)));
    session.look();
    session.onTheDoor.delete("rome");
    expect(session.look().instruction).toBe("The spot for Rome is still taken. Put it back for now, bottom left.");
  });

  describe("spoken commands", () => {
    it("'done' accepts the current magnet and moves on", () => {
      const session = new Session();
      session.look();
      session.guide.hearCommand("done");
      const output = session.look(1);
      expect(output.instruction).toMatch(/Rome/);
      expect(output.placedCount).toBe(2);
    });

    it("'skip' suggests a different magnet", () => {
      const session = new Session();
      expect(session.look().magnetId).toBe("paris");
      session.guide.hearCommand("skip");
      expect(session.look(1).magnetId).toBe("rome");
    });

    it("'how many left' answers once with the number still to place", () => {
      const session = new Session();
      session.guide.hearCommand("how_many_left");
      expect(session.look(1).reply).toBe("2 to go.");
      expect(session.look(1).reply).toBeNull();
    });

    it("'which one' and 'where' describe the magnet and its spot in words", () => {
      const session = new Session();
      session.guide.hearCommand("which_one");
      expect(session.look(1).reply).toBe("Paris. It is red, top left.");
      session.guide.hearCommand("where");
      expect(session.look(1).reply).toBe("It goes top right.");
    });

    it("names a nearby magnet as a landmark when there is one", () => {
      const session = new Session((magnets) => (magnets[0].target = at(200, 420))); // just above Oslo
      session.guide.hearCommand("where");
      expect(session.look(1).reply).toBe("It goes bottom centre, above Oslo.");
    });

    it("'repeat' says the current instruction again", () => {
      const session = new Session();
      session.guide.hearCommand("repeat");
      expect(session.look(1).reply).toBe("Pick up Paris, top left.");
    });

    it("'pause' stops it reacting until 'continue'", () => {
      const session = new Session();
      session.look();
      session.guide.hearCommand("pause");
      session.onTheDoor.delete("paris");
      expect(session.look().instruction).toBe("Paused.");
      session.guide.hearCommand("continue");
      expect(session.look().instruction).toBe("Paris goes top right.");
    });

    it("'undo' goes back to the magnet that was just accepted", () => {
      const session = new Session();
      session.look();
      session.guide.hearCommand("done"); // Paris accepted without being moved
      session.look(1);
      session.guide.hearCommand("undo");
      const output = session.look(1);
      expect(output.reply).toBe("Back to Paris. It goes top right.");
      expect(output.magnetId).toBe("paris");
    });
  });

  it("never speaks a sentence that is itself a command, so it cannot command itself", async () => {
    const { commandFromHeardText } = await import("../src/voice_commands");
    const session = new Session();
    const spoken: string[] = [];
    const record = (output: GuideOutput) => spoken.push(output.instruction, ...(output.reply ? [output.reply] : []));
    for (const command of ["how_many_left", "which_one", "where", "repeat", "pause", "continue", "check", "skip", "undo", "done", "done", "done"] as const) {
      session.guide.hearCommand(command);
      record(session.look(1));
    }
    expect(spoken.some((sentence) => sentence.startsWith("Finished"))).toBe(true);
    // Also the reply to "check" while a magnet is being carried.
    const carrying = new Session();
    carrying.look();
    carrying.onTheDoor.delete("paris");
    carrying.look();
    carrying.guide.hearCommand("check");
    record(carrying.look(1));
    for (const sentence of spoken) {
      expect(commandFromHeardText(asTheRecogniserHearsIt(sentence)), sentence).toBeNull();
      // Stricter still, because the recogniser may swallow some words: no command phrase appears in it at all.
      const words = ` ${sentence.toLowerCase().replace(/[^a-z' ]/g, " ").split(/\s+/).filter(Boolean).join(" ")} `;
      for (const entry of SPOKEN_COMMANDS) expect(words.includes(` ${entry.phrase} `), `"${sentence}" contains "${entry.phrase}"`).toBe(false);
    }
  });

  describe("seeing the door", () => {
    it("is not fooled when the camera brightens the whole picture", () => {
      const session = new Session();
      session.look();
      session.exposure = 1.25;
      expect(session.look(4).instruction).toBe("Pick up Paris, top left.");
    });

    it("does not count a magnet as lifted while a hand covers it", () => {
      const session = new Session();
      session.look();
      session.hands = [{ covers: { x: 10, y: 10, width: 60, height: 60 } }];
      expect(session.look(4).instruction).toBe("Pick up Paris, top left.");
    });

    it("finds a magnet put down right against another magnet", () => {
      // Paris's spot touches Oslo's left side.
      const session = new Session((magnets) => (magnets[0].target = at(160, 500)));
      session.look();
      session.onTheDoor.delete("paris");
      session.look();
      session.onTheDoor.set("paris", at(160, 500));
      expect(session.look(2).instruction).toMatch(/^Yes\./);
    });

    it("notices a magnet moved to its spot faster than one check", () => {
      const session = new Session();
      session.look();
      // Lifted and put on its spot between two camera pictures.
      session.onTheDoor.set("paris", at(300, 100));
      expect(session.look(4).instruction).toMatch(/Pick up Rome|^Yes\./);
      expect(session.look().placedCount).toBe(2);
    });

    it("follows a plain one-colour magnet too", () => {
      const session = new Session(() => {}, { paris: { pattern: 1, plainColour: [200, 30, 30] } });
      session.look();
      session.onTheDoor.delete("paris");
      expect(session.look().instruction).toBe("Paris goes top right.");
      session.onTheDoor.set("paris", at(300, 100));
      expect(session.look(2).instruction).toMatch(/^Yes\./);
    });

    it("works on a door covered edge to edge with magnets", () => {
      // Paris and Rome swap places in the middle of a crowd of other magnets.
      const crowd: Record<string, PictureMagnet> = {};
      const session = new Session((magnets) => {
        magnets[0].current = magnets[0].scannedAt = at(120, 200);
        magnets[0].target = at(160, 280);
        magnets[1].current = magnets[1].scannedAt = at(240, 200);
        magnets[1].target = at(240, 200);
        for (let row = 0; row < 6; row++) {
          for (let column = 0; column < 8; column++) {
            const spot = { x: 40 + column * 42, y: 120 + row * 42, width: 40, height: 40 };
            const clashes = [at(120, 200), at(240, 200), at(160, 280), at(200, 500)].some(
              (taken) => Math.abs(taken.x - spot.x) < 40 && Math.abs(taken.y - spot.y) < 40,
            );
            if (clashes) continue;
            const id = `crowd-${row}-${column}`;
            crowd[id] = { pattern: 100 + row * 8 + column };
            magnets.push({ id, name: id, colourName: "grey", current: spot, target: spot, scannedAt: spot });
          }
        }
      }, crowd);
      session.look();
      expect(session.look().instruction).toBe("Pick up Paris, in the middle.");
      session.onTheDoor.delete("paris");
      expect(session.look().instruction).toMatch(/^Paris goes /);
      session.onTheDoor.set("paris", at(160, 280));
      expect(session.look(2).instruction).toMatch(/^Yes\./);
    });
  });

  it("after 'undo', waits to see the magnet placed again instead of accepting what is already on its spot", () => {
    const session = new Session();
    session.look();
    session.onTheDoor.delete("paris");
    session.look();
    session.onTheDoor.set("paris", at(300, 100));
    expect(session.look(2).instruction).toMatch(/^Yes\./);
    session.guide.hearCommand("undo");
    const afterUndo = session.look(4);
    expect(afterUndo.instruction).not.toMatch(/^Yes/);
    expect(afterUndo.placedCount).toBe(1); // only Oslo
    // Put down again: now it counts.
    session.onTheDoor.delete("paris");
    session.look(2);
    session.onTheDoor.set("paris", at(300, 100));
    expect(session.look(2).instruction).toMatch(/^Yes\./);
  });

  describe("spoken wording for someone not looking at the screen", () => {
    it("says out loud when 'done' counts a magnet that was never picked up", () => {
      const session = new Session();
      session.look();
      session.guide.hearCommand("done");
      expect(session.look(1).reply).toBe("OK, Paris counted as on its spot.");
    });

    it("never uses a magnet as a landmark when another magnet has the same name", () => {
      // Paris's spot is just above Oslo, but there are two magnets called Oslo.
      const session = new Session((magnets) => {
        magnets[0].target = at(200, 420);
        magnets[1].name = "Oslo";
      });
      session.guide.hearCommand("where");
      expect(session.look(1).reply).toBe("It goes bottom centre.");
    });

    it("marks short steering directions, so the voice may repeat those but nothing else", () => {
      const session = new Session();
      session.look();
      session.onTheDoor.delete("paris");
      session.look();
      session.onTheDoor.set("paris", at(340, 100)); // beside its spot
      const steering = session.look();
      expect(steering.instruction).toBe("Not quite. Move it left.");
      expect(steering.isDirection).toBe(true);
      session.onTheDoor.set("paris", at(300, 100));
      expect(session.look(2).isDirection).toBe(false); // "Yes. Pick up …" is a new standing instruction
    });
  });

  it("says how far along you are at every tenth magnet", () => {
    const session = new Session((magnets) => {
      // Oslo and eight more magnets are already in place, so Paris is the tenth.
      for (let k = 0; k < 8; k++) {
        const spot = { x: 10 + k * 42, y: 200, width: 40, height: 40 };
        magnets.push({ id: `placed-${k}`, name: `placed ${k}`, colourName: "grey", current: spot, target: spot, scannedAt: spot });
      }
    }, Object.fromEntries(Array.from({ length: 8 }, (_, k) => [`placed-${k}`, { pattern: 50 + k }])));
    session.look();
    session.onTheDoor.delete("paris");
    session.look();
    session.onTheDoor.set("paris", at(300, 100));
    expect(session.look(2).instruction).toMatch(/^Yes\. That's 10, 1 to go\. Pick up /);
  });

  describe("checking the whole door", () => {
    it("counts every magnet already on its spot and outlines the rest", () => {
      const session = new Session();
      session.look();
      // Paris was put on its spot without the guide watching (while paused).
      session.guide.hearCommand("pause");
      session.onTheDoor.set("paris", at(300, 100));
      session.look();
      session.guide.hearCommand("continue");
      session.guide.hearCommand("check");
      const output = session.look(1);
      expect(output.reply).toBe("2 in place, 1 to fix. The red outlines show the spots.");
      expect(output.stillToFix).toEqual([at(300, 300)]); // Rome's spot
      expect(output.instruction).toBe("Pick up Rome, bottom left.");
    });

    it("does not count a magnet as placed when a look-alike sits on its spot and it has not moved", () => {
      // Rome looks exactly like Paris and already sits on Paris's spot; Paris has not moved.
      const session = new Session((magnets) => {
        magnets[1].current = magnets[1].scannedAt = at(300, 100);
      }, { rome: { pattern: 1 } });
      session.guide.hearCommand("check");
      expect(session.look(1).reply).not.toMatch(/^2 in place/);
    });

    it("finds a magnet moved to a wrong spot, so the guide does not think it was just lifted", () => {
      const session = new Session();
      session.look();
      session.guide.hearCommand("pause");
      session.onTheDoor.set("rome", at(120, 300)); // moved, but not to its spot
      session.look();
      session.guide.hearCommand("continue");
      session.guide.hearCommand("check");
      expect(session.look(1).reply).toBe("1 in place, 2 to fix. The red outlines show the spots.");
      // Rome's old spot is empty now; that must not read as Rome being lifted.
      expect(session.look(4).instruction).toBe("Pick up Paris, top left.");
    });

    it("catches a magnet counted as placed by a mistaken 'done'", () => {
      const session = new Session();
      session.look();
      session.guide.hearCommand("done"); // Paris counted as placed, but it never moved
      session.look(1);
      session.guide.hearCommand("check");
      expect(session.look(1).reply).toBe("1 in place, 2 to fix. The red outlines show the spots.");
    });

    it("says which magnets it cannot find", () => {
      const session = new Session();
      session.look();
      session.guide.hearCommand("pause");
      session.onTheDoor.delete("rome"); // taken off the door
      session.look();
      session.guide.hearCommand("continue");
      session.guide.hearCommand("check");
      expect(session.look(1).reply).toBe("1 in place, 2 to fix. The red outlines show the spots. I could not find Rome.");
    });

    it("says so when every magnet is in place", () => {
      const session = new Session();
      session.look();
      session.guide.hearCommand("pause");
      session.onTheDoor.set("paris", at(300, 100));
      session.onTheDoor.set("rome", at(300, 300));
      session.look();
      session.guide.hearCommand("continue");
      session.guide.hearCommand("check");
      const output = session.look(1);
      expect(output.reply).toBe("All 3 magnets are in place.");
      expect(output.finished).toBe(true);
    });
  });
});
