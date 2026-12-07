const { test, mock } = require("node:test");
const assert = require("node:assert/strict");

const state = require("../state");

test("addLoggedInUser starts a user at the origin", () => {
  const user = state.addLoggedInUser("socket-1", { username: "alice", avatarColor: "#ff0000" });
  assert.deepEqual(user.location, { x: 0, y: 0 });
  state.removeLoggedInUser("socket-1");
});

test("isUsernameTaken is case-insensitive", () => {
  state.addLoggedInUser("socket-2", { username: "Bob", avatarColor: "#00ff00" });
  assert.equal(state.isUsernameTaken("bob"), true);
  assert.equal(state.isUsernameTaken("carol"), false);
  state.removeLoggedInUser("socket-2");
});

test("updateUserLocation moves a known user and ignores unknown sockets", () => {
  state.addLoggedInUser("socket-3", { username: "dave", avatarColor: "#0000ff" });
  const updated = state.updateUserLocation("socket-3", { x: 5, y: 9 });
  assert.deepEqual(updated.location, { x: 5, y: 9 });
  assert.equal(state.updateUserLocation("no-such-socket", { x: 1, y: 1 }), null);
  state.removeLoggedInUser("socket-3");
});

test("removeLoggedInUser frees the username for reuse", () => {
  state.addLoggedInUser("socket-4", { username: "erin", avatarColor: "#123456" });
  state.removeLoggedInUser("socket-4");
  assert.equal(state.isUsernameTaken("erin"), false);
});

test("upsertAnonymousPresence is queryable immediately by zone", () => {
  const event = {
    timestamp: new Date().toISOString(),
    zone_id: "zone_test_fresh",
    occupancy_count: 1,
    movement_events: [],
    confidence: 0.5
  };
  state.upsertAnonymousPresence(event);
  const presences = state.getAnonymousPresences();
  assert.ok(presences.some((p) => p.zone_id === "zone_test_fresh"));
});

test("getAnonymousPresences drops entries older than PRESENCE_TTL_MS", () => {
  mock.timers.enable({ apis: ["Date"] });
  try {
    state.upsertAnonymousPresence({
      timestamp: new Date().toISOString(),
      zone_id: "zone_test_stale",
      occupancy_count: 1,
      movement_events: [],
      confidence: 0.5
    });
    assert.ok(state.getAnonymousPresences().some((p) => p.zone_id === "zone_test_stale"));

    mock.timers.tick(state.PRESENCE_TTL_MS + 1000);

    assert.equal(state.getAnonymousPresences().some((p) => p.zone_id === "zone_test_stale"), false);
  } finally {
    mock.timers.reset();
  }
});

const person = (id, extra = {}) => ({ person_id: id, x: 10, y: 20, in_checkin_zone: false, ...extra });

test("bindPerson links a user to a person and getState shows them on it", () => {
  state.addLoggedInUser("socket-t1", { username: "frank", avatarColor: "#111111" });
  state.setPeople([person(1, { x: 42, y: 24 }), person(2)]);
  assert.deepEqual(state.bindPerson("socket-t1", 1), { ok: true });

  const s = state.getState();
  const frank = s.loggedInUsers.find((u) => u.username === "frank");
  assert.deepEqual(frank.location, { x: 42, y: 24 });
  assert.deepEqual(s.people.find((p) => p.person_id === 1).user, { username: "frank", avatarColor: "#111111" });
  assert.equal(s.people.find((p) => p.person_id === 2).user, null); // Anonymous
  state.removeLoggedInUser("socket-t1");
  state.clearPeople();
});

test("bindPerson never takes a person bound to another user", () => {
  state.addLoggedInUser("socket-t2", { username: "gina", avatarColor: "#222222" });
  state.addLoggedInUser("socket-t3", { username: "hank", avatarColor: "#333333" });
  state.bindPerson("socket-t2", 7);
  assert.deepEqual(state.bindPerson("socket-t3", 7), { ok: false, reason: "person_taken" });
  state.removeLoggedInUser("socket-t2");
  state.removeLoggedInUser("socket-t3");
});

test("removePerson (person:lost) makes the user anonymous", () => {
  state.addLoggedInUser("socket-t4", { username: "ivy", avatarColor: "#444444" });
  state.setPeople([person(5)]);
  state.bindPerson("socket-t4", 5);
  assert.equal(state.removePerson(5), "socket-t4");
  assert.equal(state.getLoggedInUser("socket-t4").personId, null);
  assert.equal(state.removePerson(5), null);
  state.removeLoggedInUser("socket-t4");
});

test("clearPeople unbinds everyone when the camera disconnects", () => {
  state.addLoggedInUser("socket-t5", { username: "jack", avatarColor: "#555555" });
  state.setPeople([person(6)]);
  state.bindPerson("socket-t5", 6);
  assert.deepEqual(state.clearPeople(), ["socket-t5"]);
  assert.deepEqual(state.getPeople(), []);
  state.removeLoggedInUser("socket-t5");
});

test("getPeople hides people when tracks:update stops arriving", () => {
  mock.timers.enable({ apis: ["Date"] });
  try {
    state.setPeople([person(8)]);
    assert.equal(state.getPeople().length, 1);
    mock.timers.tick(state.PEOPLE_TTL_MS + 100);
    assert.equal(state.getPeople().length, 0);
  } finally {
    mock.timers.reset();
    state.clearPeople();
  }
});

test("resumeSession moves the login and its camera binding to the new connection", () => {
  state.addLoggedInUser("phone-old", { username: "frank", avatarColor: "#111111" });
  state.bindPerson("phone-old", 42);
  const sessionId = state.createSession("phone-old");

  const resumed = state.resumeSession(sessionId, "phone-new");
  assert.equal(resumed.previousSocketId, "phone-old");
  assert.equal(state.getLoggedInUser("phone-old"), null);
  assert.equal(state.getLoggedInUser("phone-new").username, "frank");
  assert.equal(state.getLoggedInUser("phone-new").personId, 42);

  // The same session works again after another reconnect
  assert.equal(state.resumeSession(sessionId, "phone-newer").previousSocketId, "phone-new");
  state.removeLoggedInUser("phone-newer");
});

test("resumeSession refuses unknown sessions and logged-out users", () => {
  assert.equal(state.resumeSession("no-such-session", "phone-x"), null);

  state.addLoggedInUser("phone-y", { username: "gina", avatarColor: "#222222" });
  const sessionId = state.createSession("phone-y");
  state.removeLoggedInUser("phone-y");
  assert.equal(state.resumeSession(sessionId, "phone-z"), null);
  assert.equal(state.getLoggedInUser("phone-z"), null);
});

test("getState never exposes session ids", () => {
  state.addLoggedInUser("phone-s", { username: "hank", avatarColor: "#333333" });
  const sessionId = state.createSession("phone-s");
  assert.equal(JSON.stringify(state.getState()).includes(sessionId), false);
  state.removeLoggedInUser("phone-s");
});
