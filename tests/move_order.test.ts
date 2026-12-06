import { describe, expect, it } from "vitest";
import { oklabFromRgb } from "../src/colour";
import { growRect, Rect, rectsOverlap } from "../src/geometry";
import { arrangeMagnets } from "../src/layout";
import { chooseNextMove, isOnItsTarget, MagnetPosition } from "../src/move_order";

const DOOR_WIDTH = 640, DOOR_HEIGHT = 900, TOLERANCE = 8;

function repeatableRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

/** Magnets scattered on the door without touching, each with a target from a real layout. */
function scatteredMagnets(count: number, seed: number): MagnetPosition[] {
  const random = repeatableRandom(seed);
  const sizes = Array.from({ length: count }, (_, i) => ({
    id: `magnet-${i}`,
    colour: oklabFromRgb(Math.floor(random() * 256), Math.floor(random() * 256), Math.floor(random() * 256)),
    width: 20 + Math.floor(random() * 40),
    height: 20 + Math.floor(random() * 40),
  }));
  const targets = arrangeMagnets(sizes, DOOR_WIDTH, DOOR_HEIGHT, "colour_wheel", 8);
  const placed: Rect[] = [];
  return sizes.map((size) => {
    for (;;) {
      const current = { x: random() * (DOOR_WIDTH - size.width), y: random() * (DOOR_HEIGHT - size.height), width: size.width, height: size.height };
      if (placed.some((other) => rectsOverlap(other, current))) continue;
      placed.push(current);
      return { id: size.id, current, target: targets.get(size.id)! };
    }
  });
}

describe("order of moves", () => {
  it.each([[10, 11], [35, 12], [60, 13]])("gets %i scattered magnets onto their targets without ever sending one onto another", (count, seed) => {
    const magnets = scatteredMagnets(count, seed);
    let moves = 0;
    for (;;) {
      const move = chooseNextMove(magnets, DOOR_WIDTH, DOOR_HEIGHT, TOLERANCE);
      if (!move) break;
      moves++;
      expect(moves).toBeLessThanOrEqual(count * 3);
      const mover = magnets.find((magnet) => magnet.id === move.magnetId)!;
      for (const other of magnets) {
        if (other.id === mover.id) continue;
        // A magnet already on its target may sit up to the tolerance off; any other magnet must not be touched at all.
        const footprint = isOnItsTarget(other, TOLERANCE) ? growRect(other.current, -TOLERANCE) : other.current;
        expect(rectsOverlap(footprint, move.destination)).toBe(false);
      }
      mover.current = move.destination;
    }
    for (const magnet of magnets) expect(isOnItsTarget(magnet, TOLERANCE)).toBe(true);
  });

  it("parks one of two magnets that sit on each other's targets, then finishes both", () => {
    const left = { x: 100, y: 100, width: 40, height: 40 };
    const right = { x: 300, y: 100, width: 40, height: 40 };
    const magnets: MagnetPosition[] = [
      { id: "a", current: left, target: right },
      { id: "b", current: right, target: left },
    ];
    const first = chooseNextMove(magnets, DOOR_WIDTH, DOOR_HEIGHT, TOLERANCE)!;
    expect(first.kind).toBe("park");
    expect(rectsOverlap(first.destination, left)).toBe(false);
    expect(rectsOverlap(first.destination, right)).toBe(false);
    magnets.find((m) => m.id === first.magnetId)!.current = first.destination;
    for (let i = 0; i < 2; i++) {
      const move = chooseNextMove(magnets, DOOR_WIDTH, DOOR_HEIGHT, TOLERANCE)!;
      expect(move.kind).toBe("place");
      magnets.find((m) => m.id === move.magnetId)!.current = move.destination;
    }
    expect(chooseNextMove(magnets, DOOR_WIDTH, DOOR_HEIGHT, TOLERANCE)).toBeNull();
  });

  it("says there is nothing to do when every magnet is already on its target", () => {
    const spot = { x: 10, y: 10, width: 30, height: 30 };
    expect(chooseNextMove([{ id: "a", current: spot, target: spot }], DOOR_WIDTH, DOOR_HEIGHT, TOLERANCE)).toBeNull();
  });

  it("never parks a magnet on a blocked area", () => {
    const left = { x: 100, y: 100, width: 40, height: 40 };
    const right = { x: 300, y: 100, width: 40, height: 40 };
    const magnets: MagnetPosition[] = [
      { id: "a", current: left, target: right },
      { id: "b", current: right, target: left },
    ];
    // Everything is blocked except a strip at the bottom of the door.
    const blocked = { x: 0, y: 150, width: DOOR_WIDTH, height: 600 };
    const move = chooseNextMove(magnets, DOOR_WIDTH, DOOR_HEIGHT, TOLERANCE, { blockedAreas: [blocked] })!;
    expect(move.kind).toBe("park");
    expect(rectsOverlap(move.destination, blocked)).toBe(false);
  });

  it("suggests the placeable magnet nearest the given point, and leaves a skipped magnet for later", () => {
    const magnets: MagnetPosition[] = [
      { id: "far", current: { x: 600, y: 850, width: 30, height: 30 }, target: { x: 300, y: 400, width: 30, height: 30 } },
      { id: "near", current: { x: 20, y: 20, width: 30, height: 30 }, target: { x: 200, y: 400, width: 30, height: 30 } },
    ];
    expect(chooseNextMove(magnets, DOOR_WIDTH, DOOR_HEIGHT, TOLERANCE)!.magnetId).toBe("far");
    expect(chooseNextMove(magnets, DOOR_WIDTH, DOOR_HEIGHT, TOLERANCE, { preferNear: { x: 0, y: 0 } })!.magnetId).toBe("near");
    const skipped = { preferNear: { x: 0, y: 0 }, magnetIdsToLeaveForLater: new Set(["near"]) };
    expect(chooseNextMove(magnets, DOOR_WIDTH, DOOR_HEIGHT, TOLERANCE, skipped)!.magnetId).toBe("far");
  });

  it("never parks a magnet where it already is or on the spot it has to free, so the moves always finish", () => {
    // Two magnets on each other's targets in a door with little spare room.
    const magnets: MagnetPosition[] = [
      { id: "a", current: { x: 4, y: 4, width: 20, height: 20 }, target: { x: 30, y: 4, width: 20, height: 20 } },
      { id: "b", current: { x: 30, y: 4, width: 20, height: 20 }, target: { x: 4, y: 4, width: 20, height: 20 } },
      { id: "c", current: { x: 60, y: 24, width: 20, height: 20 }, target: { x: 60, y: 4, width: 20, height: 20 } },
    ];
    for (let moves = 0; ; moves++) {
      expect(moves).toBeLessThan(10);
      const move = chooseNextMove(magnets, 96, 48, TOLERANCE);
      if (!move) break;
      const mover = magnets.find((m) => m.id === move.magnetId)!;
      if (move.kind === "park") expect(rectsOverlap(move.destination, mover.current)).toBe(false);
      mover.current = move.destination;
    }
    for (const magnet of magnets) expect(isOnItsTarget(magnet, TOLERANCE)).toBe(true);
  });

  it("asks for a different magnet to move out of the way after a 'skip'", () => {
    const left = { x: 100, y: 100, width: 40, height: 40 };
    const right = { x: 300, y: 100, width: 40, height: 40 };
    const magnets: MagnetPosition[] = [
      { id: "a", current: left, target: right },
      { id: "b", current: right, target: left },
    ];
    const first = chooseNextMove(magnets, DOOR_WIDTH, DOOR_HEIGHT, TOLERANCE)!;
    const afterSkip = chooseNextMove(magnets, DOOR_WIDTH, DOOR_HEIGHT, TOLERANCE, { magnetIdsToLeaveForLater: new Set([first.magnetId]) })!;
    expect(afterSkip.kind).toBe("park");
    expect(afterSkip.magnetId).not.toBe(first.magnetId);
  });
});
