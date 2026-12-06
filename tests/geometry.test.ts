import { describe, expect, it } from "vitest";
import { applyHomography, homographyFromCorners, invertHomography } from "../src/geometry";

describe("door flattening maths", () => {
  const doorCorners = [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 600 }, { x: 0, y: 600 }];
  const cornersSeenAtAnAngle = [{ x: 310, y: 120 }, { x: 900, y: 80 }, { x: 960, y: 1000 }, { x: 280, y: 900 }];

  it("sends each door corner to the corner clicked in the camera picture", () => {
    const doorToCamera = homographyFromCorners(doorCorners, cornersSeenAtAnAngle);
    doorCorners.forEach((corner, i) => {
      const seen = applyHomography(doorToCamera, corner);
      expect(seen.x).toBeCloseTo(cornersSeenAtAnAngle[i].x, 6);
      expect(seen.y).toBeCloseTo(cornersSeenAtAnAngle[i].y, 6);
    });
  });

  it("brings a camera point back to the same door point", () => {
    const doorToCamera = homographyFromCorners(doorCorners, cornersSeenAtAnAngle);
    const cameraToDoor = invertHomography(doorToCamera);
    const back = applyHomography(cameraToDoor, applyHomography(doorToCamera, { x: 123, y: 456 }));
    expect(back.x).toBeCloseTo(123, 6);
    expect(back.y).toBeCloseTo(456, 6);
  });
});
