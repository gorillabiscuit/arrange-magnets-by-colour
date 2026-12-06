import { Rect } from "../src/geometry";

/**
 * Made-up camera pictures of a door for the tests: a steel-grey door with a soft reflection
 * and fine grain, and magnets that each carry their own printed pattern.
 */

export const DOOR_WIDTH = 400;
export const DOOR_HEIGHT = 600;

/** A repeatable stream of numbers between 0 and 1. */
export function repeatableRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export interface PictureMagnet {
  /** Seeds the magnet's own printed pattern, so the same magnet looks the same wherever it is put. */
  pattern: number;
  /** A plain magnet is one colour all over, with no printed pattern. */
  plainColour?: [number, number, number];
}

export interface Hand {
  /** Where the hand covers the door, drawn as a skin-coloured patch. */
  covers: Rect;
}

export function drawDoor(
  magnets: { look: PictureMagnet; at: Rect }[],
  options: { exposure?: number; hands?: Hand[] } = {},
): ImageData {
  const data = new Uint8ClampedArray(DOOR_WIDTH * DOOR_HEIGHT * 4);
  const grain = repeatableRandom(99);
  for (let y = 0; y < DOOR_HEIGHT; y++) {
    for (let x = 0; x < DOOR_WIDTH; x++) {
      // A bright vertical reflection down the middle of the door, like on real steel.
      const reflection = 60 * Math.exp(-(((x - DOOR_WIDTH * 0.55) / 40) ** 2));
      const grey = 120 + reflection + (grain() - 0.5) * 8;
      data.set([grey, grey, grey + 3, 255], (y * DOOR_WIDTH + x) * 4);
    }
  }
  for (const { look, at } of magnets) {
    const random = repeatableRandom(look.pattern);
    // A pattern of coloured blocks, 5 pixels each, fixed to the magnet rather than to the door.
    const blockColours = Array.from({ length: 64 }, () => [random() * 255, random() * 255, random() * 255]);
    for (let row = 0; row < at.height; row++) {
      for (let column = 0; column < at.width; column++) {
        const x = at.x + column;
        const y = at.y + row;
        if (x < 0 || y < 0 || x >= DOOR_WIDTH || y >= DOOR_HEIGHT) continue;
        const colour = look.plainColour ?? blockColours[(Math.floor(row / 5) * 8 + Math.floor(column / 5)) % 64];
        data.set([...colour, 255], (y * DOOR_WIDTH + x) * 4);
      }
    }
  }
  for (const hand of options.hands ?? []) {
    for (let y = hand.covers.y; y < hand.covers.y + hand.covers.height; y++) {
      for (let x = hand.covers.x; x < hand.covers.x + hand.covers.width; x++) data.set([224, 172, 140, 255], (y * DOOR_WIDTH + x) * 4);
    }
  }
  const exposure = options.exposure ?? 1;
  if (exposure !== 1) for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) data[i + c] = data[i + c] * exposure;
  return { width: DOOR_WIDTH, height: DOOR_HEIGHT, data, colorSpace: "srgb" } as ImageData;
}

/** The 21 hand points the hand tracker would report for a hand covering this area, thumb and index finger at its centre. */
export function handPointsOver(area: Rect): { x: number; y: number }[] {
  const centre = { x: area.x + area.width / 2, y: area.y + area.height / 2 };
  return Array.from({ length: 21 }, (_, i) => ({
    x: centre.x + (i % 5 - 2) * (area.width / 5),
    y: centre.y + (Math.floor(i / 5) - 2) * (area.height / 5),
  }));
}
