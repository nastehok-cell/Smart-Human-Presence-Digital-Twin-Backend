// In-memory only — no database, no disk persistence.
// Keeps two separate states, as required by the privacy-by-design architecture:
//   loggedInUsers      - named users from the login demo (UC_1)
//   anonymousPresences - anonymous per-zone occupancy from the sensor pipeline
// plus the camera's people (tracks:update, one entry per person_id, merged
// across cameras). The only link between a name and a person is
// user.personId, set at check-in and removed on person:lost. It never leaves
// the backend except to the logged-in frontend (never to /api/presence).

const crypto = require("crypto");

const loggedInUsers = new Map(); // socketId -> { username, avatarColor, location, personId }
// sessionId -> socketId. Lets a phone that lost its connection get its login back.
// Kept apart from the users so a session id is never sent to other clients.
const sessions = new Map();
const anonymousPresences = new Map(); // zone_id -> { event, receivedAt }
const people = new Map(); // String(person_id) -> { person_id, x, y, in_checkin_zone }
let peopleReceivedAt = 0;

// A zone with no sensor:update in this window is treated as stale and
// dropped, rather than shown to the Digital Twin as permanent occupancy.
const PRESENCE_TTL_MS = 5000;

// People are hidden from the map if tracks:update stops arriving for this long.
// Bindings are NOT removed by this; only person:lost or a camera disconnect does that.
const PEOPLE_TTL_MS = 3000;

function isUsernameTaken(username) {
  const lower = username.toLowerCase();
  for (const user of loggedInUsers.values()) {
    if (user.username.toLowerCase() === lower) return true;
  }
  return false;
}

function addLoggedInUser(socketId, { username, avatarColor }) {
  const user = { username, avatarColor, location: { x: 0, y: 0 }, personId: null };
  loggedInUsers.set(socketId, user);
  return user;
}

function updateUserLocation(socketId, location) {
  const user = loggedInUsers.get(socketId);
  if (!user) return null;
  user.location = location;
  return user;
}

function removeLoggedInUser(socketId) {
  loggedInUsers.delete(socketId);
  for (const [sessionId, owner] of sessions) {
    if (owner === socketId) sessions.delete(sessionId);
  }
}

// Secret handed only to the user who logged in
function createSession(socketId) {
  const sessionId = crypto.randomBytes(24).toString("hex");
  sessions.set(sessionId, socketId);
  return sessionId;
}

// Moves a login (with its camera binding) to the phone's new connection.
// Returns { user, previousSocketId } or null if the session is unknown or expired.
function resumeSession(sessionId, socketId) {
  const previousSocketId = sessions.get(sessionId);
  if (previousSocketId === undefined) return null;
  const user = loggedInUsers.get(previousSocketId);
  if (!user) {
    sessions.delete(sessionId);
    return null;
  }
  loggedInUsers.delete(previousSocketId);
  loggedInUsers.set(socketId, user);
  sessions.set(sessionId, socketId);
  return { user, previousSocketId };
}

function getLoggedInUser(socketId) {
  return loggedInUsers.get(socketId) ?? null;
}

// tracks:update carries the full current list of people, so it replaces the previous one
function setPeople(list) {
  people.clear();
  for (const person of list) people.set(String(person.person_id), person);
  peopleReceivedAt = Date.now();
}

function getPeople() {
  if (Date.now() - peopleReceivedAt > PEOPLE_TTL_MS) return [];
  return Array.from(people.values());
}

function findUserByPerson(personId) {
  const key = String(personId);
  for (const [socketId, user] of loggedInUsers) {
    if (user.personId !== null && String(user.personId) === key) return socketId;
  }
  return null;
}

function isPersonBound(personId) {
  return findUserByPerson(personId) !== null;
}

// Links a checked-in person to a user. Never takes a person already bound to someone else.
function bindPerson(socketId, personId) {
  const user = loggedInUsers.get(socketId);
  if (!user) return { ok: false, reason: "not_logged_in" };
  const owner = findUserByPerson(personId);
  if (owner !== null && owner !== socketId) return { ok: false, reason: "person_taken" };
  user.personId = personId;
  return { ok: true };
}

// person:lost - the person becomes anonymous. Returns the socket id that was bound, or null.
function removePerson(personId) {
  people.delete(String(personId));
  const socketId = findUserByPerson(personId);
  if (socketId !== null) loggedInUsers.get(socketId).personId = null;
  return socketId;
}

// Camera disconnected or filming stopped: person ids mean nothing any more.
// Returns the unbound socket ids.
function clearPeople() {
  people.clear();
  peopleReceivedAt = 0;
  const unbound = [];
  for (const [socketId, user] of loggedInUsers) {
    if (user.personId !== null) {
      user.personId = null;
      unbound.push(socketId);
    }
  }
  return unbound;
}

function upsertAnonymousPresence(event) {
  anonymousPresences.set(event.zone_id, { event, receivedAt: Date.now() });
}

function getAnonymousPresences() {
  const now = Date.now();
  const fresh = [];
  for (const [zoneId, entry] of anonymousPresences) {
    if (now - entry.receivedAt > PRESENCE_TTL_MS) {
      anonymousPresences.delete(zoneId);
      continue;
    }
    fresh.push(entry.event);
  }
  return fresh;
}

function getState() {
  const currentPeople = getPeople();
  const byKey = new Map(currentPeople.map((p) => [String(p.person_id), p]));
  const users = Array.from(loggedInUsers.values(), (user) => {
    // A checked-in user's location follows their person
    const person = user.personId !== null ? byKey.get(String(user.personId)) : null;
    return person ? { ...user, location: { x: person.x, y: person.y } } : { ...user };
  });
  return {
    loggedInUsers: users,
    anonymousPresences: getAnonymousPresences(),
    // Unbound people have user: null and are shown as "Anonymous"
    people: currentPeople.map((person) => {
      const socketId = findUserByPerson(person.person_id);
      const user = socketId !== null ? loggedInUsers.get(socketId) : null;
      return { ...person, user: user ? { username: user.username, avatarColor: user.avatarColor } : null };
    })
  };
}

module.exports = {
  isUsernameTaken,
  addLoggedInUser,
  updateUserLocation,
  removeLoggedInUser,
  getLoggedInUser,
  createSession,
  resumeSession,
  setPeople,
  getPeople,
  bindPerson,
  isPersonBound,
  removePerson,
  clearPeople,
  upsertAnonymousPresence,
  getAnonymousPresences,
  getState,
  PRESENCE_TTL_MS,
  PEOPLE_TTL_MS
};
