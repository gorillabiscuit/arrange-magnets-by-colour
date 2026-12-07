# Arrange magnets by colour

A web app that runs on your own Mac and helps you rearrange the magnets on your fridge into a colour gradient. A camera (an iPhone works well) watches the fridge door, and a spoken guide tells you which magnet to pick up and where to put it.

Everything runs locally. No pictures or sound leave your computer.

## What it does

1. **Set up.** Point the camera at the fridge and click the four corners of the door. Optionally mark parts to leave out, such as the handle.
2. **Scan.** Meta's Segment Anything model finds every magnet. You fix any mistakes by hand, and a local vision model in LM Studio can name each magnet.
3. **Layout.** Choose one of three gradients: a colour wheel, a diagonal rainbow, or light to dark. Each is packed to fit your magnets and shown as a preview.
4. **Guide.** The app speaks one move at a time and checks through the camera that each magnet lands on its spot. You can lift any magnet that still has to move, and it tells you where that one goes. You can answer by voice: "done", "skip", "where", "which one", "undo", "how many left", "check", "pause", "continue". With AirPods, one press of the stem pauses or carries on, and two presses mean "it is on its spot, next". Keys: Space (on its spot), M (mute), P (pause), C (check).

If you would rather not be guided move by move, save the picture of the finished door from the layout screen, send it to your phone, place the magnets yourself, then say "check". The app looks at every spot at once, outlines the ones still to fix, and guides you through only those.

Your progress is saved in the browser. If the phone gets moved, go back to step 1 and drag the corner dots onto the door's corners again; the scan, names and progress are kept.

## Running it

You need [Node.js](https://nodejs.org) with [pnpm](https://pnpm.io), and [uv](https://docs.astral.sh/uv/) for the Python helper that runs Segment Anything.

```sh
pnpm install   # also downloads the speech and hand-tracking models
pnpm dev       # starts the page and the magnet finder helper
```

Then open http://localhost:5199. The first scan downloads Segment Anything 2.1 (about 900 MB) from Hugging Face.

Safari is recommended on a Mac: Chrome does not offer an iPhone as a camera.

For naming magnets, start [LM Studio](https://lmstudio.ai)'s local server with a model that can read images.

## Tests

```sh
pnpm test
cd magnet_finder && uv run --with pytest --with numpy --with opencv-python-headless pytest
```
