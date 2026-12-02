// Kill switch state. In-memory only, like state.js.
//
// Rule: if even one person declines being filmed, every camera turns off.
// filmingAllowed is false while there is any active decline, and only an
// admin reset (= end of session) clears the declines.
//
// Declines store no personal data: only when it happened and which kind of
// device sent it ("web", "button", ...). No IP, no user, no device id.
//
// The backend tells cameras with camera:permission { enabled }. A camera
// reports its state either explicitly (camera:status) or implicitly: a camera
// that keeps sending tracks:update is filming.

const crypto = require("crypto");

const DECLINE_SOURCES = ["web", "qr", "button"];
// A camera with no explicit camera:status counts as "on" while it has sent
// tracks:update within this window
const ACTIVE_MS = 3000;

const declines = []; // { at: ISO string, source }
// socketId -> { state: "on" | "off", explicit: boolean, at: ms }
const cameras = new Map();

function isFilmingAllowed() {
  return declines.length === 0;
}

function decline(source) {
  declines.push({
    at: new Date().toISOString(),
    source: DECLINE_SOURCES.includes(source) ? source : "unknown"
  });
}

function reset() {
  declines.length = 0;
}

// Explicit report from camera:status
function setCameraState(socketId, cameraState) {
  cameras.set(socketId, { state: cameraState, explicit: true, at: Date.now() });
}

// Implicit report: the camera just sent tracks:update. An explicit report wins.
function markCameraActive(socketId) {
  const known = cameras.get(socketId);
  if (known?.explicit) return;
  cameras.set(socketId, { state: "on", explicit: false, at: Date.now() });
}

function isOn(camera, now) {
  if (camera.state !== "on") return false;
  return camera.explicit || now - camera.at <= ACTIVE_MS;
}

function removeCamera(socketId) {
  return cameras.delete(socketId);
}

// What the cameras actually report, not just what the backend wants
function getStatus() {
  const now = Date.now();
  const all = Array.from(cameras.values());
  return {
    filmingAllowed: isFilmingAllowed(),
    activeDeclines: declines.length,
    cameraCount: all.length,
    camerasOn: all.filter((camera) => isOn(camera, now)).length
  };
}

// Constant-time token check. With no ADMIN_TOKEN configured, reset is disabled.
function isValidAdminToken(given, expected = process.env.ADMIN_TOKEN) {
  if (!expected || typeof given !== "string") return false;
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

module.exports = {
  ACTIVE_MS,
  isFilmingAllowed,
  decline,
  reset,
  setCameraState,
  markCameraActive,
  removeCamera,
  getStatus,
  isValidAdminToken
};
