const { test } = require("node:test");
const assert = require("node:assert/strict");

const { validateSensorUpdate, validateLogin } = require("../schema");

function validSensorEvent(overrides = {}) {
  return {
    timestamp: "2026-09-17T12:00:00.000Z",
    zone_id: "zone_1",
    occupancy_count: 2,
    movement_events: [{ x: 120.5, y: 80.2, confidence: 0.91 }],
    confidence: 0.91,
    ...overrides
  };
}

test("validateSensorUpdate accepts a well-formed event", () => {
  assert.equal(validateSensorUpdate(validSensorEvent()), true);
});

test("validateSensorUpdate rejects a missing required field", () => {
  const { confidence, ...event } = validSensorEvent();
  assert.equal(validateSensorUpdate(event), false);
});

test("validateSensorUpdate rejects unknown properties (anonymity boundary)", () => {
  assert.equal(validateSensorUpdate(validSensorEvent({ raw_frame: "..." })), false);
});

test("validateSensorUpdate rejects out-of-range confidence", () => {
  assert.equal(validateSensorUpdate(validSensorEvent({ confidence: 1.5 })), false);
});

test("validateSensorUpdate rejects negative occupancy_count", () => {
  assert.equal(validateSensorUpdate(validSensorEvent({ occupancy_count: -1 })), false);
});

test("validateLogin accepts a well-formed payload", () => {
  assert.equal(validateLogin({ username: "alice", avatarColor: "#ff0000" }), true);
});

test("validateLogin rejects a missing avatarColor", () => {
  assert.equal(validateLogin({ username: "alice" }), false);
});

test("validateLogin rejects a malformed color", () => {
  assert.equal(validateLogin({ username: "alice", avatarColor: "red" }), false);
});

test("validateLogin rejects an empty username", () => {
  assert.equal(validateLogin({ username: "", avatarColor: "#ff0000" }), false);
});

const { validateTracksUpdate, validatePersonLost, validateCheckinReply } = require("../schema");

const sensorTrack = { camera_id: 0, track_id: 4, person_id: 1, x: 1, y: 2, in_checkin_zone: true };
const sensorPerson = { person_id: 1, x: 1, y: 2, in_checkin_zone: true };

test("tracks:update accepts the sensor's payload and rejects extra fields", () => {
  const payload = { timestamp: "2026-12-02T12:00:00.000Z", tracks: [sensorTrack], people: [sensorPerson] };
  assert.equal(validateTracksUpdate(payload), true);
  assert.equal(validateTracksUpdate({ ...payload, tracks: [{ ...sensorTrack, person_id: null }] }), true);
  assert.equal(validateTracksUpdate({ ...payload, people: [{ ...sensorPerson, name: "alice" }] }), false);
  assert.equal(validateTracksUpdate({ ...payload, people: [{ ...sensorPerson, in_checkin_zone: undefined }] }), false);
  assert.equal(validateTracksUpdate([sensorPerson]), false);
});

test("person:lost and the checkin:query reply", () => {
  assert.equal(validatePersonLost({ person_id: 3 }), true);
  assert.equal(validatePersonLost({}), false);
  assert.equal(validateCheckinReply({ people: [sensorPerson], tracks: [sensorTrack] }), true);
  assert.equal(validateCheckinReply({ people: [] }), true);
  assert.equal(validateCheckinReply({ track_ids: [1] }), false);
});
