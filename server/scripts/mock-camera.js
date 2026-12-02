#!/usr/bin/env node
// Mock camera: stands in for the Python camera service so the check-in login
// can be tested without a real camera. Speaks the same contract as sensor/tracking.py:
//   tracks:update     (camera -> backend)  { timestamp, tracks: [...], people: [{ person_id, x, y, in_checkin_zone }] }
//   person:lost       (camera -> backend)  { person_id }
//   checkin:query     (backend -> camera)  answered with an acknowledgement { people, tracks } in the zone
//   camera:permission (backend -> camera)  { enabled } - nothing is sent while it is false
//
// Usage (from server/):
//   npm run mock-camera -- [--url http://localhost:3000] [--in-zone 1] [--walkers 2] [--silent]
//
// Keys while running:
//   0-3  set how many people stand in the check-in zone
//   w    everyone in the zone walks out into the room (keeps their person id)
//   l    lose every person who walked out of the zone (sends person:lost)
//   s    toggle silent mode (don't answer checkin:query -> backend times out)
//   q    quit

const { io } = require("socket.io-client");

function parseArgs(argv) {
  const args = { url: process.env.BACKEND_URL || `http://localhost:${process.env.PORT || 3000}`, inZone: 1, walkers: 2, silent: false, hz: 5 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--url") args.url = argv[++i];
    else if (a === "--in-zone") args.inZone = Number(argv[++i]);
    else if (a === "--walkers") args.walkers = Number(argv[++i]);
    else if (a === "--hz") args.hz = Number(argv[++i]);
    else if (a === "--silent") args.silent = true;
    else {
      console.error(`Unknown argument ${a}`);
      process.exit(1);
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
let map = { width: 1000, height: 600 };
let nextId = 1;
let people = []; // { person_id, x, y, tx, ty, kind: "zone" | "visitor" | "walker" }
let silent = args.silent;
let permitted = false;

// Check-in zone in map coordinates (mock only - the real zone is defined camera-side)
const zone = () => ({ x: map.width * 0.45, y: map.height * 0.85, w: map.width * 0.1, h: map.height * 0.1 });
const rand = (min, max) => min + Math.random() * (max - min);

function inZone(p) {
  const z = zone();
  return p.x >= z.x && p.x <= z.x + z.w && p.y >= z.y && p.y <= z.y + z.h;
}

function zoneSpot() {
  const z = zone();
  return { x: rand(z.x + 5, z.x + z.w - 5), y: rand(z.y + 5, z.y + z.h - 5) };
}

function roomSpot() {
  return { x: rand(30, map.width - 30), y: rand(30, map.height * 0.75) };
}

function addPerson(kind) {
  const spot = kind === "zone" ? zoneSpot() : roomSpot();
  const target = kind === "zone" ? spot : roomSpot();
  people.push({ person_id: nextId++, ...spot, tx: target.x, ty: target.y, kind });
}

function lose(person) {
  people = people.filter((p) => p !== person);
  socket.emit("person:lost", { person_id: person.person_id });
  console.log(`person:lost ${person.person_id}`);
}

function setZoneCount(n) {
  const inside = people.filter((p) => p.kind === "zone");
  for (let i = inside.length; i < n; i++) addPerson("zone");
  for (const p of inside.slice(n)) lose(p);
  console.log(`${n} in check-in zone`);
}

function step() {
  for (const p of people) {
    if (p.kind === "zone") continue; // standing still in the zone
    const dx = p.tx - p.x;
    const dy = p.ty - p.y;
    const dist = Math.hypot(dx, dy);
    const speed = map.width * 0.01;
    if (dist <= speed) {
      const t = roomSpot();
      p.tx = t.x;
      p.ty = t.y;
    } else {
      p.x += (dx / dist) * speed;
      p.y += (dy / dist) * speed;
    }
  }
}

// One fake camera (camera_id 0) whose track ids equal the person ids
function peoplePayload() {
  return people.map((p) => ({
    person_id: p.person_id,
    x: Math.round(p.x * 10) / 10,
    y: Math.round(p.y * 10) / 10,
    in_checkin_zone: inZone(p)
  }));
}

function tracksPayload(list) {
  return list.map((p) => ({ camera_id: 0, track_id: p.person_id, ...p }));
}

const socket = io(args.url, { reconnection: true });

socket.on("connect", () => console.log(`Mock camera connected to ${args.url}`));
socket.on("disconnect", () => console.log("Disconnected"));
socket.on("connect_error", (err) => console.log(`Connection error: ${err.message}`));
socket.on("sensor:error", (data) => console.log(`sensor:error: ${data?.message}`, data?.errors ?? ""));

socket.on("camera:permission", (data) => {
  permitted = Boolean(data?.enabled);
  console.log(`camera:permission ${permitted ? "enabled" : "disabled"}`);
});

socket.on("checkin:query", (ack) => {
  const inside = peoplePayload().filter((p) => p.in_checkin_zone);
  if (silent) {
    console.log(`checkin:query -> (silent, not answering)`);
    return;
  }
  console.log(`checkin:query -> people ${JSON.stringify(inside.map((p) => p.person_id))}`);
  ack({ people: inside, tracks: tracksPayload(inside) });
});

async function main() {
  try {
    const res = await fetch(`${args.url}/api/map`);
    if (res.ok) map = await res.json();
  } catch {
    console.log("Could not fetch /api/map, using 1000x600");
  }

  for (let i = 0; i < args.walkers; i++) addPerson("walker");
  setZoneCount(args.inZone);

  setInterval(() => {
    step();
    if (!socket.connected || !permitted) return;
    const list = peoplePayload();
    socket.emit("tracks:update", { timestamp: new Date().toISOString(), tracks: tracksPayload(list), people: list });
  }, 1000 / args.hz);

  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (key) => {
      if (key === "q" || key === "\u0003") process.exit(0);
      else if (/^[0-3]$/.test(key)) setZoneCount(Number(key));
      else if (key === "w") {
        for (const p of people.filter((p) => p.kind === "zone")) {
          p.kind = "visitor";
          const t = roomSpot();
          p.tx = t.x;
          p.ty = t.y;
        }
        console.log("People in the zone walked out into the room");
      } else if (key === "l") {
        const visitors = people.filter((p) => p.kind === "visitor");
        visitors.forEach(lose);
        if (!visitors.length) console.log("Nobody has walked out of the zone yet (press w first)");
      } else if (key === "s") {
        silent = !silent;
        console.log(`Silent mode ${silent ? "on" : "off"}`);
      }
    });
    console.log("Keys: 0-3 people in zone, w walk out, l lose walked-out tracks, s silent, q quit");
  }
}

main();
