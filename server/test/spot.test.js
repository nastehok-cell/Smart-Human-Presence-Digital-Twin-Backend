const { test } = require("node:test");
const assert = require("node:assert/strict");

const { createSpotCheckin } = require("../spot");

const notBound = () => false;
const onSpot = (id, x = 500, y = 300) => ({ person_id: id, x, y, in_checkin_zone: true });
const offSpot = (id, x = 100, y = 100) => ({ person_id: id, x, y, in_checkin_zone: false });

// Feeds one tracks:update per second
function feed(spot, frames, start = 0) {
  frames.forEach((people, i) => spot.record(people, start + i * 1000));
  return start + (frames.length - 1) * 1000;
}

test("links the one person who stands still on the spot for 3 seconds", () => {
  const spot = createSpotCheckin({ stillMs: 3000, stillDistance: 40, timeoutMs: 30000 });
  spot.start("phone", 0);
  const now = feed(spot, [[onSpot(7)], [onSpot(7, 505)], [onSpot(7, 498)], [onSpot(7, 502)]]);
  const [r] = spot.evaluate(now, notBound);
  assert.deepEqual(r, { socketId: "phone", type: "bound", personId: 7 });
  assert.equal(spot.isBusy(), false);
});

test("waits while the person is still walking", () => {
  const spot = createSpotCheckin({ stillMs: 3000, stillDistance: 40, timeoutMs: 30000 });
  spot.start("phone", 0);
  const now = feed(spot, [[onSpot(7, 400)], [onSpot(7, 450)], [onSpot(7, 500)], [onSpot(7, 550)]]);
  const [r] = spot.evaluate(now, notBound);
  assert.equal(r.type, "progress");
  assert.equal(r.step, "hold");
});

test("tells the user to walk to the spot when nobody is on it", () => {
  const spot = createSpotCheckin({ stillMs: 3000 });
  spot.start("phone", 0);
  const now = feed(spot, [[offSpot(7)], [offSpot(7)]]);
  const [r] = spot.evaluate(now, notBound);
  assert.equal(r.step, "walk");
});

test("refuses to link when two people are on the spot", () => {
  const spot = createSpotCheckin({ stillMs: 3000 });
  spot.start("phone", 0);
  const frame = [onSpot(7, 480), onSpot(8, 520)];
  const now = feed(spot, [frame, frame, frame, frame]);
  const [r] = spot.evaluate(now, notBound);
  assert.equal(r.type, "progress");
  assert.equal(r.step, "alone");
});

test("ignores people already linked to another login", () => {
  const spot = createSpotCheckin({ stillMs: 3000 });
  spot.start("phone", 0);
  const frame = [onSpot(7, 480), onSpot(8, 520)];
  const now = feed(spot, [frame, frame, frame, frame]);
  const [r] = spot.evaluate(now, (id) => id === 8);
  assert.deepEqual(r, { socketId: "phone", type: "bound", personId: 7 });
});

test("a new track id starts the 3 seconds over", () => {
  const spot = createSpotCheckin({ stillMs: 3000 });
  spot.start("phone", 0);
  const now = feed(spot, [[onSpot(7)], [onSpot(7)], [onSpot(9)], [onSpot(9)]]);
  const [r] = spot.evaluate(now, notBound);
  assert.equal(r.type, "progress");
});

test("times out when nobody stands still in time", () => {
  const spot = createSpotCheckin({ stillMs: 3000, timeoutMs: 5000 });
  spot.start("phone", 0);
  const [r] = spot.evaluate(5000, notBound);
  assert.deepEqual(r, { socketId: "phone", type: "timeout" });
  assert.equal(spot.isBusy(), false);
});

test("only one login waits at a time", () => {
  const spot = createSpotCheckin();
  assert.equal(spot.start("phone-1", 0), true);
  assert.equal(spot.start("phone-2", 0), false);
  spot.cancel("phone-1");
  assert.equal(spot.start("phone-2", 0), true);
});

test("a waiting login follows its phone to a new connection", () => {
  const spot = createSpotCheckin({ stillMs: 3000 });
  spot.start("old", 0);
  spot.move("old", "new");
  const now = feed(spot, [[onSpot(7)], [onSpot(7)], [onSpot(7)], [onSpot(7)]]);
  const [r] = spot.evaluate(now, notBound);
  assert.equal(r.socketId, "new");
  assert.equal(r.type, "bound");
});

test("progress is only marked as changed when the step changes", () => {
  const spot = createSpotCheckin({ stillMs: 3000 });
  spot.start("phone", 0);
  spot.record([offSpot(7)], 0);
  assert.equal(spot.evaluate(0, notBound)[0].changed, false); // "walk" was already sent at start
  spot.record([offSpot(7)], 1000);
  assert.equal(spot.evaluate(1000, notBound)[0].changed, false);
});

test("progress is marked as changed when the user reaches the spot", () => {
  const spot = createSpotCheckin({ stillMs: 3000 });
  spot.start("phone", 0);
  spot.record([onSpot(7)], 0);
  assert.equal(spot.evaluate(0, notBound)[0].changed, true);
});
