import { applyHomography, distanceBetween, Homography, homographyFromCorners, invertHomography, Point } from "./geometry";

/**
 * How the camera picture relates to the flat "door picture" the rest of the app works in.
 * Door coordinates are pixels of the flattened picture: (0,0) is the top-left corner the
 * user clicked, x grows to the right, y grows downward.
 */
export interface DoorView {
  doorWidth: number;
  doorHeight: number;
  doorToCamera: Homography;
  cameraToDoor: Homography;
}

/**
 * @param cornersInCamera the clicked corners in camera pixels, in the order
 *   top-left, top-right, bottom-right, bottom-left.
 * @param longestSideInDoorPixels size of the flattened picture along its longer side.
 */
export function doorViewFromCorners(
  cornersInCamera: Point[],
  longestSideInDoorPixels: number,
  /** Keep the door picture this size, so positions found earlier stay valid when the corners are re-aligned. */
  keepSize?: { width: number; height: number },
): DoorView {
  const [topLeft, topRight, bottomRight, bottomLeft] = cornersInCamera;
  const seenWidth = (distanceBetween(topLeft, topRight) + distanceBetween(bottomLeft, bottomRight)) / 2;
  const seenHeight = (distanceBetween(topLeft, bottomLeft) + distanceBetween(topRight, bottomRight)) / 2;
  const scale = longestSideInDoorPixels / Math.max(seenWidth, seenHeight);
  const doorWidth = keepSize?.width ?? Math.round(seenWidth * scale);
  const doorHeight = keepSize?.height ?? Math.round(seenHeight * scale);
  const doorCorners = [
    { x: 0, y: 0 },
    { x: doorWidth, y: 0 },
    { x: doorWidth, y: doorHeight },
    { x: 0, y: doorHeight },
  ];
  const doorToCamera = homographyFromCorners(doorCorners, cornersInCamera);
  return { doorWidth, doorHeight, doorToCamera, cameraToDoor: invertHomography(doorToCamera) };
}

/**
 * Redraws the camera frame as if the camera looked at the door straight on.
 * `detailScale` above 1 gives a sharper picture of the same door (used once, for magnet cut-outs).
 */
export function flattenCameraFrame(cameraFrame: ImageData, view: DoorView, detailScale = 1): ImageData {
  const outputWidth = Math.round(view.doorWidth * detailScale);
  const outputHeight = Math.round(view.doorHeight * detailScale);
  const output = new ImageData(outputWidth, outputHeight);
  const source = new Uint32Array(cameraFrame.data.buffer, cameraFrame.data.byteOffset, cameraFrame.width * cameraFrame.height);
  const target = new Uint32Array(output.data.buffer);
  const h = view.doorToCamera;
  for (let row = 0; row < outputHeight; row++) {
    const doorY = (row + 0.5) / detailScale;
    for (let column = 0; column < outputWidth; column++) {
      const doorX = (column + 0.5) / detailScale;
      const w = h[6] * doorX + h[7] * doorY + h[8];
      const cameraX = Math.floor((h[0] * doorX + h[1] * doorY + h[2]) / w);
      const cameraY = Math.floor((h[3] * doorX + h[4] * doorY + h[5]) / w);
      if (cameraX >= 0 && cameraX < cameraFrame.width && cameraY >= 0 && cameraY < cameraFrame.height) {
        target[row * outputWidth + column] = source[cameraY * cameraFrame.width + cameraX];
      }
    }
  }
  return output;
}

export function cameraPointToDoor(view: DoorView, cameraPoint: Point): Point {
  return applyHomography(view.cameraToDoor, cameraPoint);
}
