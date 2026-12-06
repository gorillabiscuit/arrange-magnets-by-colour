import { describe, expect, it } from "vitest";
import { commandFromHeardText, SPOKEN_COMMANDS } from "../src/voice_commands";

describe("understanding what was heard", () => {
  it("recognises every command phrase on its own", () => {
    for (const entry of SPOKEN_COMMANDS) expect(commandFromHeardText(entry.phrase)).toBe(entry.command);
  });

  it("tolerates one unknown noise next to a command", () => {
    expect(commandFromHeardText("[unk] done")).toBe("done");
    expect(commandFromHeardText("how many left [unk]")).toBe("how_many_left");
  });

  it("ignores a command word inside ordinary talk", () => {
    expect(commandFromHeardText("[unk] continue [unk]")).toBeNull();
    expect(commandFromHeardText("[unk] left")).toBeNull();
    expect(commandFromHeardText("done done")).toBeNull();
    expect(commandFromHeardText("")).toBeNull();
  });
});
