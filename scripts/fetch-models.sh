#!/bin/sh
# Downloads the models the app runs locally, which are too large to keep in the repository:
# the speech recogniser's English model and Google's hand-tracking model, and copies the
# hand tracker's engine out of node_modules. Run once after `pnpm install` (it runs by itself then).
set -e
cd "$(dirname "$0")/.."
mkdir -p public/vosk public/mediapipe
cp node_modules/@mediapipe/tasks-vision/wasm/* public/mediapipe/
[ -f public/mediapipe/hand_landmarker.task ] || curl -sSfL -o public/mediapipe/hand_landmarker.task \
  https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task
[ -f public/vosk/vosk-model-small-en-us-0.15.tar.gz ] || curl -sSfL -o public/vosk/vosk-model-small-en-us-0.15.tar.gz \
  https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-us-0.15.tar.gz
echo "Models are in place."
