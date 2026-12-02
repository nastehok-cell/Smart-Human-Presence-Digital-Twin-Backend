const Ajv = require("ajv");

const ajv = new Ajv({ allErrors: true });

// Anonymous sensor event, as produced by sensor/sensor_service.py
const sensorUpdateSchema = {
  type: "object",
  required: ["timestamp", "zone_id", "occupancy_count", "movement_events", "confidence"],
  additionalProperties: false,
  properties: {
    timestamp: { type: "string" },
    zone_id: { type: "string" },
    occupancy_count: { type: "integer", minimum: 0 },
    movement_events: {
      type: "array",
      items: {
        type: "object",
        required: ["x", "y", "confidence"],
        additionalProperties: false,
        properties: {
          x: { type: "number" },
          y: { type: "number" },
          confidence: { type: "number", minimum: 0, maximum: 1 }
        }
      }
    },
    confidence: { type: "number", minimum: 0, maximum: 1 }
  }
};

const loginSchema = {
  type: "object",
  required: ["username", "avatarColor"],
  additionalProperties: false,
  properties: {
    username: { type: "string", minLength: 1, maxLength: 32 },
    avatarColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" }
  }
};

// Camera tracker contract, as sent by the sensor's tracking.py.
// One Python process can run several cameras; it merges their tracks into
// people (person_id). additionalProperties: false so nothing else (names,
// images) can slip through.
const personId = { type: "integer", minimum: 0 };

const trackSchema = {
  type: "object",
  required: ["camera_id", "track_id", "person_id", "x", "y", "in_checkin_zone"],
  additionalProperties: false,
  properties: {
    camera_id: { type: "integer" },
    track_id: { type: "integer" },
    person_id: { anyOf: [personId, { type: "null" }] },
    x: { type: "number" },
    y: { type: "number" },
    in_checkin_zone: { type: "boolean" }
  }
};

const personSchema = {
  type: "object",
  required: ["person_id", "x", "y", "in_checkin_zone"],
  additionalProperties: false,
  properties: {
    person_id: personId,
    x: { type: "number" },
    y: { type: "number" },
    in_checkin_zone: { type: "boolean" }
  }
};

const tracksUpdateSchema = {
  type: "object",
  required: ["timestamp", "tracks", "people"],
  additionalProperties: false,
  properties: {
    timestamp: { type: "string" },
    tracks: { type: "array", maxItems: 400, items: trackSchema },
    people: { type: "array", maxItems: 200, items: personSchema }
  }
};

const personLostSchema = {
  type: "object",
  required: ["person_id"],
  additionalProperties: false,
  properties: { person_id: personId }
};

// The camera's reply (Socket.IO acknowledgement) to checkin:query:
// the people and tracks currently in the check-in zone
const checkinReplySchema = {
  type: "object",
  required: ["people"],
  additionalProperties: false,
  properties: {
    people: { type: "array", maxItems: 200, items: personSchema },
    tracks: { type: "array", maxItems: 400, items: trackSchema }
  }
};

// Kill switch: optional explicit report from a camera
const cameraStatusSchema = {
  type: "object",
  required: ["state"],
  additionalProperties: false,
  properties: { state: { enum: ["on", "off"] } }
};

module.exports = {
  validateCameraStatus: ajv.compile(cameraStatusSchema),
  validateSensorUpdate: ajv.compile(sensorUpdateSchema),
  validateLogin: ajv.compile(loginSchema),
  validateTracksUpdate: ajv.compile(tracksUpdateSchema),
  validatePersonLost: ajv.compile(personLostSchema),
  validateCheckinReply: ajv.compile(checkinReplySchema)
};
