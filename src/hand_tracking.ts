import { FilesetResolver, HandLandmarker } from "@mediapipe/tasks-vision";
import { Point } from "./geometry";

/** Index of the thumb tip and index fingertip in the 21 points the hand model returns per hand. */
export const THUMB_TIP = 4;
export const INDEX_FINGER_TIP = 8;

export interface HandTracker {
  /** Returns, for each hand in view, its 21 points in camera pixels. */
  findHandsInCameraFrame(video: HTMLVideoElement, timestampMilliseconds: number): Point[][];
}

export async function startHandTracker(): Promise<HandTracker> {
  const files = await FilesetResolver.forVisionTasks("/mediapipe");
  const landmarker = await HandLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: "/mediapipe/hand_landmarker.task", delegate: "GPU" },
    runningMode: "VIDEO",
    numHands: 2,
  });
  return {
    findHandsInCameraFrame(video, timestampMilliseconds) {
      const result = landmarker.detectForVideo(video, timestampMilliseconds);
      return result.landmarks.map((hand) => hand.map((point) => ({ x: point.x * video.videoWidth, y: point.y * video.videoHeight })));
    },
  };
}
