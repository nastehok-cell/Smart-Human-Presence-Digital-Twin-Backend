// Check-in spot (CHECKIN_MODE=spot).
//
// After logging in at the door, the user walks to a marked spot that the room
// camera sees and stands still. The login is linked to the one person who has
// stood still on the spot (in_checkin_zone) for STILL_MS. Only positions over
// time are used: nothing about what people look like.
//
// Only one login waits at a time, so two visitors cannot swap places.

const STILL_MS = Number(process.env.CHECKIN_STILL_MS) || 3000;
// How far (map units) someone may sway and still count as standing still
const STILL_DISTANCE = Number(process.env.CHECKIN_STILL_DISTANCE) || 40;
const SPOT_TIMEOUT_MS = Number(process.env.CHECKIN_SPOT_TIMEOUT_MS) || 30000;
// Position history kept per person (a little more than STILL_MS)
const HISTORY_MS = STILL_MS + 2000;

const SPOT_MESSAGES = {
  walk: "Walk to the marked spot and stand still.",
  hold: "Stand still...",
  alone: "Stand on the marked spot alone.",
  spot_timeout: "Nobody stood still on the marked spot in time. Try again.",
  spot_busy: "Someone else is checking in right now. Wait a moment and try again."
};

function createSpotCheckin({
  stillMs = STILL_MS,
  stillDistance = STILL_DISTANCE,
  timeoutMs = SPOT_TIMEOUT_MS
} = {}) {
  const waiting = new Map(); // socketId -> { deadline, lastStep }
  const history = new Map(); // String(person_id) -> [{ t, x, y, inZone }], oldest first

  // Every tracks:update: remember where each person was
  function record(people, now) {
    const seen = new Set();
    for (const p of people) {
      const key = String(p.person_id);
      seen.add(key);
      const list = history.get(key) ?? [];
      list.push({ t: now, x: p.x, y: p.y, inZone: p.in_checkin_zone, personId: p.person_id });
      while (list.length && now - list[0].t > HISTORY_MS) list.shift();
      history.set(key, list);
    }
    // A person missing from the update starts over (a new track id has no past)
    for (const key of history.keys()) if (!seen.has(key)) history.delete(key);
  }

  // How long this person has stood still on the spot, in ms (0 = not on the spot)
  function stillFor(list) {
    const latest = list[list.length - 1];
    if (!latest || !latest.inZone) return 0;
    let earliest = latest;
    for (let i = list.length - 2; i >= 0; i--) {
      const s = list[i];
      if (!s.inZone || Math.hypot(s.x - latest.x, s.y - latest.y) > stillDistance) break;
      earliest = s;
    }
    return latest.t - earliest.t;
  }

  function isBusy() {
    return waiting.size > 0;
  }

  // Returns false if someone else is already waiting
  function start(socketId, now) {
    if (waiting.size > 0 && !waiting.has(socketId)) return false;
    // The caller already told the user to walk to the spot
    waiting.set(socketId, { deadline: now + timeoutMs, lastStep: "walk:0" });
    return true;
  }

  function cancel(socketId) {
    waiting.delete(socketId);
  }

  // Session resume: the waiting login moved to a new connection
  function move(fromSocketId, toSocketId) {
    const entry = waiting.get(fromSocketId);
    if (!entry) return;
    waiting.delete(fromSocketId);
    waiting.set(toSocketId, entry);
  }

  // Decide for every waiting login. isBound(personId) -> true if already linked to someone.
  // Returns [{ socketId, type: "bound", personId } | { socketId, type: "timeout" }
  //          | { socketId, type: "progress", step, secondsLeft, changed }]
  function evaluate(now, isBound) {
    const results = [];
    const onSpot = [];
    for (const list of history.values()) {
      const latest = list[list.length - 1];
      if (latest.inZone && !isBound(latest.personId)) {
        onSpot.push({ personId: latest.personId, still: stillFor(list) });
      }
    }
    const ready = onSpot.filter((p) => p.still >= stillMs);

    for (const [socketId, entry] of waiting) {
      if (now >= entry.deadline) {
        waiting.delete(socketId);
        results.push({ socketId, type: "timeout" });
        continue;
      }
      if (ready.length === 1 && onSpot.length === 1) {
        waiting.delete(socketId);
        results.push({ socketId, type: "bound", personId: ready[0].personId });
        continue;
      }
      let step;
      let secondsLeft = 0;
      if (onSpot.length > 1) step = "alone";
      else if (onSpot.length === 1) {
        step = "hold";
        secondsLeft = Math.max(1, Math.ceil((stillMs - onSpot[0].still) / 1000));
      } else step = "walk";
      const key = `${step}:${secondsLeft}`;
      results.push({ socketId, type: "progress", step, secondsLeft, changed: key !== entry.lastStep });
      entry.lastStep = key;
    }
    return results;
  }

  return { record, start, cancel, move, isBusy, evaluate };
}

module.exports = { createSpotCheckin, SPOT_MESSAGES, STILL_MS, SPOT_TIMEOUT_MS };
