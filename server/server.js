require("dotenv").config();
const http = require("http");
const express = require("express");
const cors = require("cors");
const { Server } = require("socket.io");

const state = require("./state");
const {
  validateSensorUpdate,
  validateLogin,
  validateTracksUpdate,
  validatePersonLost,
  validateCameraStatus
} = require("./schema");
const privacy = require("./privacy");
const { createCheckin, CAMERA_ROOM, MESSAGES } = require("./checkin");
const { createSpotCheckin, SPOT_MESSAGES } = require("./spot");
const mapData = require("./map.json");

const PORT = process.env.PORT || 3000;
const BROADCAST_INTERVAL_MS = 500;
const CORS_ORIGIN = process.env.CORS_ORIGIN || "*";
// Set CHECKIN_REQUIRED=false to log in without a camera (old demo behaviour, no binding)
const CHECKIN_REQUIRED = process.env.CHECKIN_REQUIRED !== "false";
// zone (default): the login is linked to the one person in the check-in zone.
// spot: the door camera checks that one person is at the door, then the login is
// linked to the person who stands still on the check-in spot (see spot.js).
const CHECKIN_MODE = process.env.CHECKIN_MODE === "spot" ? "spot" : "zone";
// A login survives this long after its phone disconnects (screen lock, network hiccup),
// so the phone can reconnect with session:resume and keep its camera binding
const SESSION_GRACE_MS = Number(process.env.SESSION_GRACE_MS) || 10 * 60 * 1000;
// socketId -> timer that removes the login if its phone does not come back
const graceTimers = new Map();

const app = express();
app.use(cors({ origin: CORS_ORIGIN }));

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: CORS_ORIGIN },
});

app.get("/api/map", (req, res) => {
  res.json(mapData);
});

// Lightweight polling alternative to the Socket.IO connection, for
// Digital Twin clients that don't want to hold a persistent socket (UC_13).
app.get("/api/presence", (req, res) => {
  res.json(state.getAnonymousPresences());
});

const checkin = createCheckin(io);
const spot = createSpotCheckin();

// In spot mode the camera's answer is about the door, not the zone
function checkinMessage(reason) {
  if (CHECKIN_MODE === "spot" && (reason === "empty" || reason === "several")) {
    return "Stand alone in front of the door camera";
  }
  return MESSAGES[reason] ?? SPOT_MESSAGES[reason];
}

// Tell waiting logins how it is going, and link the one standing still on the spot
function runSpotCheckins() {
  const isBound = (personId) => state.isPersonBound(personId);
  let changed = false;
  for (const r of spot.evaluate(Date.now(), isBound)) {
    if (r.type === "bound") {
      const bound = state.bindPerson(r.socketId, r.personId);
      if (bound.ok) {
        io.to(r.socketId).emit("checkin:success", { personId: r.personId });
        changed = true;
      } else {
        io.to(r.socketId).emit("checkin:error", { message: checkinMessage(bound.reason), reason: bound.reason });
      }
    } else if (r.type === "timeout") {
      io.to(r.socketId).emit("checkin:error", { message: SPOT_MESSAGES.spot_timeout, reason: "spot_timeout" });
    } else if (r.changed) {
      io.to(r.socketId).emit("checkin:progress", {
        step: r.step,
        secondsLeft: r.secondsLeft,
        message: r.step === "hold" ? `Stand still... ${r.secondsLeft}` : SPOT_MESSAGES[r.step]
      });
    }
  }
  if (changed) broadcastState();
}

function broadcastState() {
  io.emit("state:update", {
    ...state.getState(),
    checkinRequired: CHECKIN_REQUIRED,
    privacy: privacy.getStatus()
  });
}

// Kill switch. camera:permission { enabled } goes to every connected socket:
// the camera does not have to identify itself first (it waits for permission
// before opening). It is sent on connect and on every change. Browsers ignore it.
function permissionPayload() {
  return { enabled: privacy.isFilmingAllowed() };
}

function declineFilming(source) {
  privacy.decline(source);
  io.emit("camera:permission", permissionPayload());
  // No tracking while cameras are off: checked-in users become anonymous
  notifyPersonLost(state.clearPeople());
  broadcastState();
}

// Optional { "source": "web" | "qr" | "button" }. Never fails on the body:
// a missing, empty or malformed body still counts as a decline.
function readSource(raw) {
  try {
    return JSON.parse(raw)?.source;
  } catch {
    return undefined;
  }
}

// No login, no camera and no personal data: anyone (web page, QR, physical button) can decline
app.post(
  "/api/privacy/decline",
  express.text({ type: () => true, limit: "1kb" }),
  (req, res) => {
    declineFilming(typeof req.body === "string" ? readSource(req.body) : undefined);
    res.json(privacy.getStatus());
  }
);

app.get("/api/privacy", (req, res) => {
  res.json(privacy.getStatus());
});

// Admin reset = end of the session: clears every decline and lets the cameras film again
app.post("/api/privacy/reset", (req, res) => {
  const header = req.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : req.get("x-admin-token");
  if (!process.env.ADMIN_TOKEN) {
    res.status(503).json({ message: "Reset is disabled: ADMIN_TOKEN is not configured" });
    return;
  }
  if (!privacy.isValidAdminToken(token)) {
    res.status(401).json({ message: "Invalid admin token" });
    return;
  }
  privacy.reset();
  io.emit("camera:permission", permissionPayload());
  broadcastState();
  res.json(privacy.getStatus());
});

const LOST_MESSAGE = "The camera lost track of you, so you now appear as Anonymous. Step into the check-in zone alone and check in again.";

function notifyPersonLost(socketIds) {
  for (const socketId of socketIds) {
    io.to(socketId).emit("checkin:lost", { message: LOST_MESSAGE });
  }
}

function isCamera(socket) {
  return socket.rooms.has(CAMERA_ROOM);
}

io.on("connection", (socket) => {
  // A camera that just connected learns right away whether it may film
  socket.emit("camera:permission", permissionPayload());

  socket.on("privacy:decline", (payload) => {
    declineFilming(payload?.source);
  });

  socket.on("camera:status", (payload) => {
    if (!validateCameraStatus(payload)) {
      socket.emit("sensor:error", { message: "Invalid camera:status", errors: validateCameraStatus.errors });
      return;
    }
    privacy.setCameraState(socket.id, payload.state);
    broadcastState();
  });

  // Demo login flow (UC_1) — named users
  // Check-in (UC_1): the login is bound to the one person in the check-in zone
  let checkinInProgress = false;

  socket.on("login", async (payload) => {
    if (!validateLogin(payload)) {
      socket.emit("login:error", { message: "Invalid login payload" });
      return;
    }
    if (state.isUsernameTaken(payload.username)) {
      socket.emit("login:error", { message: "Username already taken" });
      return;
    }
    if (!CHECKIN_REQUIRED) {
      const user = state.addLoggedInUser(socket.id, payload);
      socket.emit("login:success", { ...user, sessionId: state.createSession(socket.id) });
      broadcastState();
      return;
    }
    if (checkinInProgress) return;

    if (!privacy.isFilmingAllowed()) {
      socket.emit("login:error", { message: MESSAGES.filming_off, reason: "filming_off" });
      return;
    }
    if (CHECKIN_MODE === "spot" && spot.isBusy()) {
      socket.emit("login:error", { message: SPOT_MESSAGES.spot_busy, reason: "spot_busy" });
      return;
    }
    checkinInProgress = true;
    const result = await checkin.query();
    checkinInProgress = false;
    if (!socket.connected) return;

    if (!result.ok) {
      socket.emit("login:error", { message: checkinMessage(result.reason), reason: result.reason });
      return;
    }
    // Re-check: someone may have taken the name while we waited for the camera
    if (state.isUsernameTaken(payload.username)) {
      socket.emit("login:error", { message: "Username already taken" });
      return;
    }
    if (CHECKIN_MODE === "spot") {
      // One person at the door: log in, then link them on the check-in spot
      if (!spot.start(socket.id, Date.now())) {
        socket.emit("login:error", { message: SPOT_MESSAGES.spot_busy, reason: "spot_busy" });
        return;
      }
      state.addLoggedInUser(socket.id, payload);
      socket.emit("login:success", {
        ...state.getLoggedInUser(socket.id),
        sessionId: state.createSession(socket.id),
        checkinPending: true
      });
      socket.emit("checkin:progress", { step: "walk", secondsLeft: 0, message: SPOT_MESSAGES.walk });
      broadcastState();
      return;
    }
    state.addLoggedInUser(socket.id, payload);
    const bound = state.bindPerson(socket.id, result.personId);
    if (!bound.ok) {
      state.removeLoggedInUser(socket.id);
      socket.emit("login:error", { message: checkinMessage(bound.reason), reason: bound.reason });
      return;
    }
    socket.emit("login:success", {
      ...state.getLoggedInUser(socket.id),
      sessionId: state.createSession(socket.id)
    });
    broadcastState();
  });

  // A phone that lost its connection gets its login (and camera binding) back
  socket.on("session:resume", (payload) => {
    const sessionId = payload?.sessionId;
    if (typeof sessionId !== "string" || sessionId.length === 0 || sessionId.length > 100) {
      socket.emit("session:expired");
      return;
    }
    if (state.getLoggedInUser(socket.id)) return; // already logged in on this connection
    const resumed = state.resumeSession(sessionId, socket.id);
    if (!resumed) {
      socket.emit("session:expired");
      return;
    }
    clearTimeout(graceTimers.get(resumed.previousSocketId));
    graceTimers.delete(resumed.previousSocketId);
    spot.move(resumed.previousSocketId, socket.id);
    socket.emit("session:resumed", state.getLoggedInUser(socket.id));
    broadcastState();
  });

  // A logged-in user who was lost by the camera checks in again without logging out
  socket.on("checkin", async () => {
    const user = state.getLoggedInUser(socket.id);
    if (!user) {
      socket.emit("checkin:error", { message: "Log in first", reason: "not_logged_in" });
      return;
    }
    if (checkinInProgress) return;
    if (!privacy.isFilmingAllowed()) {
      socket.emit("checkin:error", { message: MESSAGES.filming_off, reason: "filming_off" });
      return;
    }
    if (CHECKIN_MODE === "spot") {
      // Already inside: just stand still on the spot again
      if (!spot.start(socket.id, Date.now())) {
        socket.emit("checkin:error", { message: SPOT_MESSAGES.spot_busy, reason: "spot_busy" });
        return;
      }
      socket.emit("checkin:progress", { step: "walk", secondsLeft: 0, message: SPOT_MESSAGES.walk });
      return;
    }

    checkinInProgress = true;
    const result = await checkin.query();
    checkinInProgress = false;
    if (!socket.connected || !state.getLoggedInUser(socket.id)) return;

    const bound = result.ok ? state.bindPerson(socket.id, result.personId) : result;
    if (!bound.ok) {
      socket.emit("checkin:error", { message: checkinMessage(bound.reason), reason: bound.reason });
      return;
    }
    socket.emit("checkin:success", { personId: result.personId });
    broadcastState();
  });

  socket.on("user:move", (location) => {
    if (
      !location ||
      typeof location.x !== "number" ||
      typeof location.y !== "number"
    ) {
      return;
    }
    // A checked-in user's position comes from the camera, not from the client
    if (state.getLoggedInUser(socket.id)?.personId != null) return;
    state.updateUserLocation(socket.id, location);
    broadcastState();
  });

  socket.on("logout", () => {
    spot.cancel(socket.id);
    state.removeLoggedInUser(socket.id);
    clearTimeout(graceTimers.get(socket.id));
    graceTimers.delete(socket.id);
    broadcastState();
  });

  // Sensor pipeline (Python client) — anonymous presence only
  socket.on("sensor:update", (payload) => {
    if (!privacy.isFilmingAllowed()) return; // nothing from cameras is kept while filming is off
    if (!validateSensorUpdate(payload)) {
      socket.emit("sensor:error", {
        message: "Invalid sensor event",
        errors: validateSensorUpdate.errors,
      });
      return;
    }
    state.upsertAnonymousPresence(payload);
  });

  // Camera tracker (Python client, sensor/tracking.py). The socket that sends
  // tracks:update is treated as the camera and receives checkin:query.
  socket.on("tracks:update", (payload) => {
    if (!validateTracksUpdate(payload)) {
      socket.emit("sensor:error", {
        message: "Invalid tracks:update",
        errors: validateTracksUpdate.errors
      });
      return;
    }
    socket.join(CAMERA_ROOM);
    privacy.markCameraActive(socket.id);
    if (!privacy.isFilmingAllowed()) return;
    state.setPeople(payload.people);
    if (CHECKIN_MODE === "spot") {
      spot.record(payload.people, Date.now());
      runSpotCheckins();
    }
  });

  // track:lost { camera_id, track_id } is also sent, but only matters to the
  // sensor: one camera losing a track does not mean the person is gone.
  socket.on("person:lost", (payload) => {
    if (!isCamera(socket)) return;
    if (!validatePersonLost(payload)) {
      socket.emit("sensor:error", { message: "Invalid person:lost", errors: validatePersonLost.errors });
      return;
    }
    const socketId = state.removePerson(payload.person_id);
    if (socketId !== null) notifyPersonLost([socketId]);
    broadcastState();
  });

  socket.on("disconnecting", () => {
    // Without the camera its person ids mean nothing: everyone becomes anonymous
    if (isCamera(socket)) notifyPersonLost(state.clearPeople());
  });

  socket.on("disconnect", () => {
    if (privacy.removeCamera(socket.id)) broadcastState();
    if (!state.getLoggedInUser(socket.id)) return;
    // Keep the login for a while: the phone may just have locked its screen
    const socketId = socket.id;
    graceTimers.set(socketId, setTimeout(() => {
      graceTimers.delete(socketId);
      spot.cancel(socketId);
      state.removeLoggedInUser(socketId);
      broadcastState();
    }, SESSION_GRACE_MS));
  });
});

// Periodic broadcast so anonymous presence updates reach clients even
// without a login/logout event triggering it.
setInterval(broadcastState, BROADCAST_INTERVAL_MS);
// Time-outs also happen when the camera sends nothing
if (CHECKIN_MODE === "spot") setInterval(runSpotCheckins, 1000);

server.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT} (check-in mode: ${CHECKIN_MODE})`);
});
