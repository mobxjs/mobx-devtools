// Runs the hard-to-inspect values from test/fixtures/trickyValues.js through
// serialize -> structuredClone (what window.postMessage does) -> deserialize, as if the user
// expanded every object. The e2e test test/e2e/inspectFixtures.js checks the same values in the UI.
const expect = require('unexpected');
const { cases } = require('../test/fixtures/trickyValues');

// Bridge.js reads `window` when it loads.
const hadWindow = Object.prototype.hasOwnProperty.call(global, 'window');
if (!hadWindow) global.window = {};
const { default: Bridge, allowedComplexObjects, symbols } = require('./Bridge');

// Allow every object reachable from `value`, like a user who expands everything.
function allowAll(value, seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  allowedComplexObjects.add(value);
  const children =
    typeof value.entries === 'function' && !Array.isArray(value)
      ? [...value.entries()].flat()
      : Object.keys(value).map(key => {
          try {
            return value[key];
          } catch (e) {
            return undefined; // throwing getter
          }
        });
  children.forEach(child => allowAll(child, seen));
}

function roundTrip(value) {
  const sent = [];
  const backend = new Bridge({ listen() {}, send: msg => sent.push(structuredClone(msg)) });
  let deliver;
  const frontend = new Bridge({
    listen(fn) {
      deliver = fn;
    },
    send() {},
  });
  const received = [];
  frontend.sub('inspect', data => received.push(data));
  backend.flushBufferSlice([{ eventName: 'inspect', eventData: { data: value } }]);
  deliver(sent[0]);
  return received[0].data;
}

function findSerializationErrors(value, path = [], seen = new Set(), found = []) {
  if (!value || typeof value !== 'object' || seen.has(value)) return found;
  seen.add(value);
  if (value[symbols.type] === 'serializationError') found.push(path.join('.'));
  Object.keys(value).forEach(key =>
    findSerializationErrors(value[key], path.concat(key), seen, found),
  );
  return found;
}

describe('Bridge serialization of tricky values', () => {
  beforeEach(() => allowedComplexObjects.clear());
  after(() => {
    allowedComplexObjects.clear();
    if (!hadWindow) delete global.window;
  });

  Object.keys(cases).forEach(name => {
    it(name, () => {
      const value = cases[name]();
      allowAll(value);
      const decoded = roundTrip(value);
      // Only a throwing getter may become a SerializerError.
      const expected = name === 'throwingGetter' ? ['bad'] : [];
      expect(findSerializationErrors(decoded), 'to equal', expected);
    });
  });
});
