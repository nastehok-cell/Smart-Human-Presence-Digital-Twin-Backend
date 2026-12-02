#!/usr/bin/env node
// Mock camera for the kill switch: behaves like the real camera's privacy side
// so the flow can be tested without a camera. Speaks the same contract as
// sensor/camera_control.py:
//   camera:permission (backend -> camera)  { enabled }, on connect and on every change
//   camera:status     (camera -> backend)  { state: "on" | "off" } (optional: the real
//                                          sensor counts as "on" while it sends tracks:update)
//
// The camera is fail-safe: it starts "off", turns on only with permission, and
// turns off on { enabled: false } or when the socket drops.
//
// Usage (from server/):
//   npm run mock-camera-privacy -- [--url http://localhost:3000]

const { io } = require("socket.io-client");

function parseArgs(argv) {
  const args = { url: process.env.BACKEND_URL || `http://localhost:${process.env.PORT || 3000}` };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--url") args.url = argv[++i];
    else {
      console.error(`Unknown argument ${argv[i]}`);
      process.exit(1);
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const time = () => new Date().toISOString().slice(11, 23);
const log = (msg) => console.log(`${time()} ${msg}`);

let permitted = false;
let cameraState = "off";

const socket = io(args.url, { reconnection: true });

function reportState() {
  if (socket.connected) socket.emit("camera:status", { state: cameraState });
}

// Mirrors the camera loop: turn on/off on a change of permission
function update(reason) {
  const next = permitted ? "on" : "off";
  if (next === cameraState) return;
  cameraState = next;
  log(`CAMERA ${next.toUpperCase()} (${reason})`);
  reportState();
}

socket.on("connect", () => {
  log(`connected to ${args.url}`);
  reportState();
});
socket.on("disconnect", () => {
  log("disconnected from backend");
  permitted = false;
  update("socket dropped");
});
socket.on("connect_error", () => {}); // reconnects quietly

socket.on("camera:permission", (data) => {
  permitted = Boolean(data?.enabled);
  update(`camera:permission ${permitted ? "enabled" : "disabled"}`);
});

log("mock camera starting OFF");
