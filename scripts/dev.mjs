// Starts the magnet page and the magnet finder helper together, and stops both on Ctrl+C.
// If a magnet finder is already running (for example one started earlier), it is used as is.
import { spawn } from "node:child_process";

const children = [];
const stopAll = () => children.forEach((child) => child.kill("SIGTERM"));

async function finderAlreadyRunning() {
  try {
    return (await fetch("http://127.0.0.1:5198/health")).ok;
  } catch {
    return false;
  }
}

if (await finderAlreadyRunning()) {
  console.log("A magnet finder is already running on port 5198; using that one.");
} else {
  children.push(spawn("uv", ["run", "--quiet", "magnet_finder/server.py"], { stdio: "inherit" }));
}
children.push(spawn("pnpm", ["exec", "vite", "--port", "5199", "--strictPort"], { stdio: "inherit" }));

for (const child of children) {
  child.on("exit", (code) => {
    if (code) console.error(`A part of the app stopped with an error (exit code ${code}); stopping the rest.`);
    stopAll();
    process.exitCode = code ?? 0;
  });
}
process.on("SIGINT", stopAll);
process.on("SIGTERM", stopAll);
