// A small reader for GTFS-realtime feeds (protobuf), as Trafiklab serves them for SL.
// It reads only what the app uses: vehicle positions, and each trip's stops with their times.
// No library and no browser-only APIs, so it runs in tests too.

const text = new TextDecoder();

// Calls onField(number, wireType, value) for every field of one protobuf message.
// value: a number for varints and fixed numbers, the raw bytes for length-delimited fields.
function eachField(bytes, onField) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const varint = () => {
    let value = 0;
    let scale = 1;
    for (;;) {
      const byte = bytes[at++];
      value += (byte & 0x7f) * scale;
      if (byte < 0x80 || at >= bytes.length) return value;
      scale *= 128;
    }
  };
  while (at < bytes.length) {
    const tag = varint();
    const number = Math.floor(tag / 8);
    const wire = tag % 8;
    if (wire === 0) {
      onField(number, wire, varint());
    } else if (wire === 1) {
      onField(number, wire, view.getFloat64(at, true));
      at += 8;
    } else if (wire === 2) {
      const length = varint();
      onField(number, wire, bytes.subarray(at, at + length));
      at += length;
    } else if (wire === 5) {
      onField(number, wire, view.getFloat32(at, true));
      at += 4;
    } else {
      return; // a kind of field this feed never uses: stop rather than misread the rest
    }
  }
}

function readTrip(bytes) {
  const trip = { tripId: '', routeId: '', startDate: '' };
  eachField(bytes, (number, wire, value) => {
    if (wire !== 2) return;
    if (number === 1) trip.tripId = text.decode(value);
    else if (number === 3) trip.startDate = text.decode(value);
    else if (number === 5) trip.routeId = text.decode(value);
  });
  return trip;
}

function readVehicleId(bytes) {
  let id = '';
  eachField(bytes, (number, wire, value) => {
    if (number === 1 && wire === 2) id = text.decode(value);
  });
  return id;
}

function readVehicle(bytes) {
  const vehicle = { tripId: '', routeId: '', startDate: '', vehicleId: '', lat: null, lon: null, bearing: null, speed: null, time: null };
  eachField(bytes, (number, wire, value) => {
    if (number === 1 && wire === 2) Object.assign(vehicle, readTrip(value));
    else if (number === 8 && wire === 2) vehicle.vehicleId = readVehicleId(value);
    else if (number === 5 && wire === 0) vehicle.time = value * 1000;
    else if (number === 2 && wire === 2) {
      eachField(value, (field, kind, amount) => {
        if (kind !== 5) return;
        if (field === 1) vehicle.lat = amount;
        else if (field === 2) vehicle.lon = amount;
        else if (field === 3) vehicle.bearing = amount;
        else if (field === 5) vehicle.speed = amount;
      });
    }
  });
  return vehicle;
}

function readEvent(bytes) {
  let time = null;
  eachField(bytes, (number, wire, value) => {
    if (number === 2 && wire === 0) time = value * 1000;
  });
  return time;
}

function readTripUpdate(bytes) {
  const update = { tripId: '', routeId: '', startDate: '', vehicleId: '', stops: [] };
  eachField(bytes, (number, wire, value) => {
    if (wire !== 2) return;
    if (number === 1) Object.assign(update, readTrip(value));
    else if (number === 3) update.vehicleId = readVehicleId(value);
    else if (number === 2) {
      const stop = { stopId: '', sequence: null, arrival: null, departure: null };
      eachField(value, (field, kind, amount) => {
        if (field === 1 && kind === 0) stop.sequence = amount;
        else if (field === 4 && kind === 2) stop.stopId = text.decode(amount);
        else if (field === 2 && kind === 2) stop.arrival = readEvent(amount);
        else if (field === 3 && kind === 2) stop.departure = readEvent(amount);
      });
      update.stops.push(stop);
    }
  });
  return update;
}

/**
 * Reads a whole feed. `bytes` is a Uint8Array (already unzipped: browsers do that by themselves).
 * Returns { time, vehicles, trips }:
 *   vehicles  [{ tripId, routeId, startDate, vehicleId, lat, lon, bearing, speed, time }]
 *   trips     [{ tripId, routeId, startDate, vehicleId, stops: [{ stopId, sequence, arrival, departure }] }]
 * Times are milliseconds. A feed holds one kind or the other; the other list is then empty.
 */
export function readFeed(bytes) {
  const feed = { time: null, vehicles: [], trips: [] };
  eachField(bytes, (number, wire, value) => {
    if (wire !== 2) return;
    if (number === 1) {
      eachField(value, (field, kind, amount) => {
        if (field === 3 && kind === 0) feed.time = amount * 1000;
      });
    } else if (number === 2) {
      eachField(value, (field, kind, amount) => {
        if (kind !== 2) return;
        if (field === 4) feed.vehicles.push(readVehicle(amount));
        else if (field === 3) feed.trips.push(readTripUpdate(amount));
      });
    }
  });
  return feed;
}
