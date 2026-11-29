// Hard-to-inspect values, shared by the inspect-fixtures playground page, its e2e test
// (test/e2e/inspectFixtures.js) and the serialization unit test (src/Bridge-trickyValues-test.js).
//
// Each case is a builder that returns a fresh value. Use fixed values only (no Date.now(),
// no random values), so the panel output is the same on every run.
//
// CommonJS on purpose: the e2e test runs in plain Node without Babel and reads the case names.
/* global BigInt */
const { observable } = require('mobx');

class Point {
  constructor(x, y) {
    this.x = x;
    this.y = y;
  }
}

function namedFn() {}

// A common MobX store shape: items in a map point back to their store.
class TodoStore {
  constructor() {
    this.todos = observable.map();
    this.todos.set('a', new Todo(this, 'first'));
  }
}

class Todo {
  constructor(store, title) {
    this.store = store;
    this.title = title;
  }
}

// Long enough to hit both the 500-character cut in serialize() and the 200-character cut
// in the panel preview.
const LONG_STRING = 'abcdefghij'.repeat(60);

const cases = {
  primitives: () => ({
    str: 'hello',
    empty: '',
    long: LONG_STRING,
    int: 42,
    float: 1.5,
    negative: -7,
    nan: NaN,
    infinity: Infinity,
    yes: true,
    no: false,
    nothing: null,
    undef: undefined,
  }),

  specialObjects: () => ({
    symbol: Symbol('sym'),
    date: new Date(Date.UTC(2020, 0, 2, 3, 4, 5)),
    regexp: /ab+c/gi,
    fn: namedFn,
    arrow: () => {},
    instance: new Point(1, 2),
    error: new Error('boom'),
    promise: new Promise(() => {}),
    weakMap: new WeakMap(),
  }),

  throwingGetter: () => ({
    ok: 1,
    get bad() {
      throw new Error('getter failed');
    },
  }),

  mobxContainers: () => ({
    object: observable({ a: 1, nested: { b: [1, 2, { c: 'd' }] } }),
    array: observable([1, { x: 1 }, [2, 3]]),
    map: observable.map({ k1: 'v1', k2: { deep: true } }),
    set: observable.set(['a', 2]),
    plainMap: new Map([
      ['a', 1],
      ['b', { c: 2 }],
    ]),
    plainSet: new Set(['x', 3]),
    mixed: { list: [new Map([['inner', observable.map({ leaf: 'yes' })]])] },
  }),

  // Issue #43: map entries that window.postMessage can't clone.
  mapWithNonCloneableValues: () => ({
    observableMap: observable.map({
      item: { count: 1, handler: namedFn },
      point: new Point(3, 4),
      inner: observable({ x: 1 }),
    }),
    plainMap: new Map([
      ['fn', namedFn],
      ['obs', observable.array([1, 2])],
    ]),
  }),

  setWithNonCloneableValues: () => ({
    plainSet: new Set([namedFn]),
    observableSet: observable.set([new Point(5, 6)]),
  }),

  mapNumberKeys: () => ({
    plainMap: new Map([
      [1, 'one'],
      [2, 'two'],
    ]),
    observableMap: observable.map([
      [10, 'ten'],
      [20, { twenty: 20 }],
    ]),
  }),

  mapOtherPrimitiveKeys: () =>
    new Map([
      [true, 'true key'],
      [null, 'null key'],
      [undefined, 'undefined key'],
    ]),

  mapObjectKeys: () =>
    new Map([
      [{ id: 1 }, 'plain object key'],
      [new Point(0, 0), 'instance key'],
    ]),

  mapSymbolKeys: () => new Map([[Symbol('key'), 'symbol key']]),

  setOfObjects: () => ({
    plainSet: new Set([{ label: 'x' }]),
    observableSet: observable.set([{ label: 'y' }]),
  }),

  cyclesPlain: () => {
    const root = { name: 'root' };
    root.self = root;
    root.child = { parent: root };
    return root;
  },

  cyclesMap: () => {
    const map = new Map();
    map.set('self', map);
    return map;
  },

  cyclesInstance: () => {
    const point = new Point(0, 0);
    point.self = point;
    return point;
  },

  parentPointers: () => new TodoStore(),

  // Maps alternate with plain objects, so every level needs a new inspect round trip.
  deepNesting: () => {
    let value = { level: 10 };
    for (let level = 9; level >= 1; level -= 1) {
      value = level % 2 ? new Map([['next', value]]) : { level, next: value };
    }
    return value;
  },

  bigint: () => ({ big: BigInt(10) }),

  domNode: () =>
    typeof document === 'undefined' ? undefined : { node: document.createElement('div') },
};

module.exports = { cases, Point, namedFn, LONG_STRING };
