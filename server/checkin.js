// Check-in: who is who after login.
//
// The backend asks the camera which people are in the check-in zone
// (`checkin:query`). The camera answers with a Socket.IO acknowledgement
// { people: [{ person_id, ... }], tracks: [...] }.
// Exactly one person -> that person is the user who is logging in.
//
// Each acknowledgement belongs to its own query, so queries can overlap safely.

const { validateCheckinReply } = require("./schema");

const CAMERA_ROOM = "cameras";
const CHECKIN_TIMEOUT_MS = Number(process.env.CHECKIN_TIMEOUT_MS) || 2000;

const MESSAGES = {
  filming_off: "Cameras are off because someone declined being filmed, so check-in is not available.",
  no_camera: "No camera is connected, so check-in is not available right now.",
  timeout: "The camera did not answer in time. Please try again.",
  invalid_reply: "The camera gave an unexpected answer. Please try again.",
  empty: "Step into the check-in zone alone",
  several: "Step into the check-in zone alone",
  person_taken: "Someone who is already checked in is standing in the check-in zone. Step into the check-in zone alone"
};

// Pure decision on the person ids in the check-in zone
function classify(personIds) {
  const unique = [...new Set(personIds.map(String))];
  if (unique.length === 0) return { ok: false, reason: "empty" };
  if (unique.length > 1) return { ok: false, reason: "several" };
  return { ok: true, personId: personIds.find((id) => String(id) === unique[0]) };
}

// Person ids in the check-in zone, from every camera's reply.
// Returns null if any reply is malformed.
function personIdsInZone(replies) {
  const ids = [];
  for (const reply of replies) {
    if (!validateCheckinReply(reply)) return null;
    for (const person of reply.people) {
      if (person.in_checkin_zone) ids.push(person.person_id);
    }
  }
  return ids;
}

function createCheckin(io, { timeoutMs = CHECKIN_TIMEOUT_MS } = {}) {
  // Resolves to { ok: true, personId } or { ok: false, reason }. Never rejects.
  async function query() {
    const cameras = await io.in(CAMERA_ROOM).fetchSockets();
    if (cameras.length === 0) return { ok: false, reason: "no_camera" };

    let replies;
    try {
      replies = await io.to(CAMERA_ROOM).timeout(timeoutMs).emitWithAck("checkin:query");
    } catch {
      return { ok: false, reason: "timeout" };
    }
    const ids = personIdsInZone(replies);
    if (ids === null) return { ok: false, reason: "invalid_reply" };
    return classify(ids);
  }

  return { query };
}

module.exports = { createCheckin, classify, personIdsInZone, CAMERA_ROOM, CHECKIN_TIMEOUT_MS, MESSAGES };
