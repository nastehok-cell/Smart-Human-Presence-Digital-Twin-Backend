const { test } = require("node:test");
const assert = require("node:assert/strict");

const privacy = require("../privacy");
const { validateCameraStatus } = require("../schema");

test("filming is allowed until someone declines", () => {
  privacy.reset();
  assert.equal(privacy.isFilmingAllowed(), true);
  privacy.decline("web");
  assert.equal(privacy.isFilmingAllowed(), false);
  privacy.reset();
});

test("one active decline is enough, and only reset clears them", () => {
  privacy.reset();
  privacy.decline("button");
  privacy.decline("web");
  assert.equal(privacy.getStatus().activeDeclines, 2);
  assert.equal(privacy.isFilmingAllowed(), false);
  privacy.reset();
  assert.equal(privacy.isFilmingAllowed(), true);
});

test("status reports what the cameras say, not just the flag", () => {
  privacy.setCameraState("cam-a", "on");
  privacy.setCameraState("cam-b", "off");
  const status = privacy.getStatus();
  assert.equal(status.cameraCount, 2);
  assert.equal(status.camerasOn, 1);
  assert.equal(privacy.removeCamera("cam-a"), true);
  assert.equal(privacy.removeCamera("cam-a"), false);
  privacy.removeCamera("cam-b");
});

test("a camera sending tracks:update counts as on until it goes quiet", () => {
  const { mock } = require("node:test");
  mock.timers.enable({ apis: ["Date"] });
  try {
    privacy.markCameraActive("cam-c");
    assert.equal(privacy.getStatus().camerasOn, 1);
    mock.timers.tick(privacy.ACTIVE_MS + 100);
    assert.equal(privacy.getStatus().camerasOn, 0);
    assert.equal(privacy.getStatus().cameraCount, 1);
    // An explicit camera:status wins over the implicit one
    privacy.setCameraState("cam-c", "off");
    privacy.markCameraActive("cam-c");
    assert.equal(privacy.getStatus().camerasOn, 0);
  } finally {
    mock.timers.reset();
    privacy.removeCamera("cam-c");
  }
});

test("admin token check", () => {
  assert.equal(privacy.isValidAdminToken("secret", "secret"), true);
  assert.equal(privacy.isValidAdminToken("wrong", "secret"), false);
  assert.equal(privacy.isValidAdminToken(undefined, "secret"), false);
  // No token configured -> reset is never allowed
  assert.equal(privacy.isValidAdminToken("", ""), false);
  assert.equal(privacy.isValidAdminToken("x", undefined), false);
});

test("camera:status payload", () => {
  assert.equal(validateCameraStatus({ state: "on" }), true);
  assert.equal(validateCameraStatus({ state: "off" }), true);
  assert.equal(validateCameraStatus({ state: "maybe" }), false);
  assert.equal(validateCameraStatus({ status: "on" }), false);
});
