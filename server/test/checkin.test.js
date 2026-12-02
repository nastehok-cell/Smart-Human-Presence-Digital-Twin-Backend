const { test } = require("node:test");
const assert = require("node:assert/strict");

const { createCheckin, classify, personIdsInZone } = require("../checkin");

// Minimal stand-in for the Socket.IO server: fakes the camera room and the
// cameras' acknowledgements to checkin:query
function fakeIo(cameraCount, answer) {
  const emitted = [];
  return {
    emitted,
    in: () => ({ fetchSockets: async () => Array(cameraCount).fill({}) }),
    to: () => ({
      timeout: () => ({
        emitWithAck: async (event) => {
          emitted.push(event);
          return answer();
        }
      })
    })
  };
}

const inZone = (id) => ({ person_id: id, x: 80, y: 520, in_checkin_zone: true });

test("classify binds exactly one person", () => {
  assert.deepEqual(classify([7]), { ok: true, personId: 7 });
});

test("classify rejects zero or several people", () => {
  assert.deepEqual(classify([]), { ok: false, reason: "empty" });
  assert.deepEqual(classify([1, 2]), { ok: false, reason: "several" });
});

test("classify treats the same person seen by two cameras as one", () => {
  assert.deepEqual(classify([3, 3]), { ok: true, personId: 3 });
});

test("personIdsInZone reads every camera's reply and rejects bad ones", () => {
  assert.deepEqual(personIdsInZone([{ people: [inZone(1)] }, { people: [inZone(2)] }]), [1, 2]);
  assert.deepEqual(personIdsInZone([{ people: [{ ...inZone(1), in_checkin_zone: false }] }]), []);
  assert.equal(personIdsInZone([{ track_ids: [1] }]), null);
});

test("query asks the camera and resolves with its answer", async () => {
  const io = fakeIo(1, () => [{ people: [inZone(3)], tracks: [] }]);
  const result = await createCheckin(io).query();
  assert.deepEqual(io.emitted, ["checkin:query"]);
  assert.deepEqual(result, { ok: true, personId: 3 });
});

test("query fails fast when no camera is connected", async () => {
  const io = fakeIo(0, () => []);
  assert.deepEqual(await createCheckin(io).query(), { ok: false, reason: "no_camera" });
  assert.deepEqual(io.emitted, []);
});

test("query times out when the camera does not answer", async () => {
  const io = fakeIo(1, () => {
    throw new Error("operation has timed out");
  });
  assert.deepEqual(await createCheckin(io).query(), { ok: false, reason: "timeout" });
});

test("query reports a malformed camera reply", async () => {
  const io = fakeIo(1, () => [{ track_ids: [1] }]);
  assert.deepEqual(await createCheckin(io).query(), { ok: false, reason: "invalid_reply" });
});
