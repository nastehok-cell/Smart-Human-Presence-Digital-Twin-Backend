# Backend API Spec

Node.js + Express + Socket.IO backend for the Smart Human Presence pilot.
No persistent storage — all state is in-memory only (privacy rules US_2, UC_7).

## Socket.IO events

### Client -> Server

| Event | Payload | Notes |
|---|---|---|
| `login` | `{ username: string, avatarColor: "#rrggbb" }` | UC_1. Rejected with `login:error` if the username is already taken or the payload is invalid. With check-in on (default), the backend first asks the camera who is in the check-in zone, see "Check-in" below. |
| `checkin` | — | A logged-in user whom the camera lost checks in again without logging out. Answered with `checkin:success` or `checkin:error`. |
| `user:move` | `{ x: number, y: number }` | Updates the caller's avatar location. Ignored while the caller is bound to a camera person (the camera sets the position). |
| `logout` | — | Removes the caller from `loggedInUsers`. |
| `sensor:update` | See "Sensor event schema" below | Sent by the Python sensor process (UC_9). Validated with Ajv; invalid payloads get a `sensor:error` reply and are dropped. |
| `tracks:update` | `{ timestamp, tracks: [{ camera_id, track_id, person_id, x, y, in_checkin_zone }], people: [{ person_id, x, y, in_checkin_zone }] }` | Camera tracker (`sensor/tracking.py`), about once per second. `people` merges the tracks of all cameras into one entry per person and is the full current list (replaces the previous one). The sending socket is put in the `cameras` room and counts as a camera that is on. Invalid payloads get `sensor:error`. |
| `track:lost` | `{ camera_id, track_id }` | Sent by the camera; the backend ignores it (one camera losing a track does not mean the person is gone). |
| `person:lost` | `{ person_id }` | Camera tracker: the person is gone from every camera. Removes the binding; the user gets `checkin:lost` and shows as Anonymous. Only accepted from a socket that has sent `tracks:update`. |
| `camera:status` | `{ state: "on" \| "off" }` | Optional explicit report of what the camera is actually doing. Without it, a camera counts as on while it keeps sending `tracks:update`. Drives the "Cameras on/off" status in `state:update.privacy` and `GET /api/privacy`. |
| `privacy:decline` | `{ source? }` | Same as `POST /api/privacy/decline`, for socket clients. |

### Server -> Client

| Event | Payload | Notes |
|---|---|---|
| `login:success` | `{ username, avatarColor, location, personId }` | Sent to the socket that just logged in. `personId` is the bound camera person (`null` when `CHECKIN_REQUIRED=false`). |
| `login:error` | `{ message, reason? }` | `reason` is one of `filming_off`, `no_camera`, `timeout`, `invalid_reply`, `empty`, `several`, `person_taken` for check-in failures. |
| `checkin:success` | `{ personId }` | Reply to `checkin`. |
| `checkin:error` | `{ message, reason }` | Reply to `checkin`. Same reasons as `login:error`, plus `not_logged_in`. |
| `checkin:lost` | `{ message }` | Sent to a user the camera lost (`person:lost`, the camera disconnected, or filming was declined). They stay logged in but show as Anonymous. |
| `checkin:query` | — | Sent to the `cameras` room with an acknowledgement. The camera answers `{ people, tracks }`: who is in the check-in zone right now. |
| `camera:permission` | `{ enabled: boolean }` | Kill switch. Sent to each newly connected socket and to all sockets on every change (a decline or an admin reset). The camera opens only while `enabled` is true. Browsers ignore it. |
| `sensor:error` | `{ message, errors }` | |
| `state:update` | `{ loggedInUsers: [...], anonymousPresences: [...], people: [...], checkinRequired, privacy }` | Broadcast to all clients on every change and on a fixed interval (500ms). Each person is `{ person_id, x, y, in_checkin_zone, user }`, where `user` is `{ username, avatarColor }` for a checked-in person and `null` for Anonymous. A checked-in user's `location` follows their person. |

A client disconnecting (tab closed, network drop) is treated the same as `logout`.

## REST

| Method | Path | Response |
|---|---|---|
| GET | `/api/map` | Contents of `server/map.json` — zone polygons for the test area. |
| GET | `/api/privacy` | Kill switch status: `{ filmingAllowed, activeDeclines, cameraCount, camerasOn }`. `camerasOn` counts cameras whose last `camera:status` was `on`, or, without one, that sent `tracks:update` in the last 3 s. |
| POST | `/api/privacy/decline` | Anyone can call it: no login, no camera, any body (optional `{ "source": "web" \| "qr" \| "button" }`; a missing or malformed body still counts). Returns the status. |
| POST | `/api/privacy/reset` | Admin only: `Authorization: Bearer <ADMIN_TOKEN>` (or `X-Admin-Token`). Clears all declines and sends `camera:permission { enabled: true }`. 401 with a wrong or missing token, 503 if `ADMIN_TOKEN` is not set. |
| GET | `/api/presence` | Array of the latest `sensor:update` event per zone (the `anonymousPresences` slice of `state:update`). A zone with no update in the last 5s (`PRESENCE_TTL_MS` in `server/state.js`) is dropped rather than returned stale. |

## Check-in

Links a login to a person the camera sees, without face recognition:

1. The user stands alone in the marked check-in zone and logs in.
2. The backend emits `checkin:query` to the camera and waits up to
   `CHECKIN_TIMEOUT_MS` (default 2000) for its acknowledgement.
3. Exactly one person in the zone: the login succeeds and `person_id -> user`
   is stored in memory. Zero or several people: `login:error`
   "Step into the check-in zone alone". No camera connected or no answer in
   time: `login:error` with a clear message, nothing is bound.
4. `person:lost` (or the camera disconnecting) removes the binding. The user
   stays logged in, is shown as Anonymous and can send `checkin` to bind again.

The binding uses `person_id`, not `track_id`: the sensor merges the tracks of
several cameras into one person, so a user stays bound when they walk from one
camera's view into another's. A person already bound to another user is never
re-bound (`person_taken`).

`CHECKIN_REQUIRED=false` restores the old login without a camera (no binding).

### Mock camera

`server/scripts/mock-camera.js` speaks the camera side of this contract, so the
flow can be tested without the real camera:

```bash
cd server
npm install                      # once, installs socket.io-client (dev dependency)
npm run dev                      # terminal 1: backend
npm run mock-camera              # terminal 2: 2 walkers + 1 person in the check-in zone
npm run mock-camera -- --in-zone 2   # login rejected: several in the zone
npm run mock-camera -- --in-zone 0   # login rejected: nobody in the zone
npm run mock-camera -- --silent      # login rejected: camera timeout
```

Keys while it runs: `0`-`3` people in the zone, `w` people in the zone walk out
into the room, `l` lose everyone who walked out (`person:lost`), `s` toggle
silent, `q` quit. Use `--url` if the backend is not on `http://localhost:3000`.

## Kill switch

Rule: if even one person declines being filmed, every camera shuts down.

- The backend keeps `filmingAllowed` and a list of active declines; any
  decline makes it `false`. A decline stores only its time and source
  (`web`, `qr`, `button`), no personal data.
- On a decline the backend emits `camera:permission { enabled: false }` at
  once, unbinds all checked-in users (`checkin:lost`) and drops
  `sensor:update` / `tracks:update` until reset. Login with check-in is
  refused with reason `filming_off`.
- The camera is fail-safe on its side: it starts closed, opens only after
  `camera:permission { enabled: true }`, and closes when the socket to the
  backend drops, so a stopped backend turns it off too.
- Filming resumes only after `POST /api/privacy/reset` with the admin token.

```bash
# decline (what a physical button would call)
curl -X POST http://localhost:3000/api/privacy/decline
# admin reset
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" http://localhost:3000/api/privacy/reset
```

### Mock camera (kill switch)

`server/scripts/mock-camera-privacy.js` acts like the camera's privacy side:
it starts off, turns on with `camera:permission { enabled: true }`, off with
`{ enabled: false }` or when the socket drops, and reports each change with
`camera:status`.

```bash
cd server
ADMIN_TOKEN=some-secret npm run dev        # terminal 1
npm run mock-camera-privacy                # terminal 2 (--url ...)
```

It can run next to `npm run mock-camera` (people + check-in).

## Sensor event schema

Produced by `sensor/sensor_service.py`, validated by `server/schema.js`:

```json
{
  "timestamp": "2026-09-17T12:00:00.000Z",
  "zone_id": "zone_1",
  "occupancy_count": 2,
  "movement_events": [
    { "x": 120.5, "y": 80.2, "confidence": 0.91 }
  ],
  "confidence": 0.91
}
```

`x`/`y` are already in floor-plan coordinates (post-homography), matching
`server/map.json`'s coordinate space. The raw camera frame is never
transmitted — only this derived, anonymous JSON object.

## Digital Twin integration (UC_13)

The Digital Twin team should only ever see `anonymousPresences`, never
`loggedInUsers`. Two integration options:

1. **Implemented:** poll `GET /api/presence` for the latest anonymous
   state — a lighter-weight alternative to a persistent socket
   connection, and the recommended default.
2. **Future option, not yet implemented:** subscribe to the same
   Socket.IO server on a dedicated namespace/topic that emits only the
   `anonymousPresences` slice of `state:update`, for callers that need
   push updates instead of polling.

`/api/presence` never includes people, names or bindings.

## In-memory state shape (`server/state.js`)

```js
loggedInUsers: Map<socketId, { username, avatarColor, location: { x, y }, personId }>
anonymousPresences: Map<zone_id, { event: latestSensorEvent, receivedAt: number }>
people: Map<String(person_id), { person_id, x, y, in_checkin_zone }>
```

Nothing here is written to disk or a database — restarting the server
clears all state.
