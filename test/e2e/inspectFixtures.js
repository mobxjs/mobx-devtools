// Opens every hard-to-inspect value from test/fixtures/trickyValues.js in the Changes tab,
// expands it fully and compares what the panel shows with the real objects in the page.
//
// Checks for every case:
// - no uncaught error in the page (backend, e.g. DataCloneError) or in the devtools (render crash),
//   and the devtools UI is still mounted;
// - every expand gets its inspect result (the spinner goes away);
// - no SerializerError, except for values whose getter really throws;
// - every rendered row matches the real object, found by an independent walker in the page:
//   map keys (names and order), set size, array indexes, object keys, and equal
//   strings, numbers, booleans, null and undefined.
// Plus a few fixed display rules (DISPLAY_RULES) that the walker can't derive from the data.
const { assert } = require('chai');
const prepare = require('../prepare');
const { startDevServer } = require('../../packages/playground/webpack.makeConfig');
const { cases, LONG_STRING } = require('../fixtures/trickyValues');

// Cases that fail today. They stay in the fixture and are skipped here. Run them with
// INSPECT_KNOWN_FAILURES=1 to see the current failures; remove a case from this list once it passes.
const NAME_CRASH = 'crashes the panel: DataView passes the key to DataItem as the row name';
// DataItem opens a row by itself when its value is already inspected, so a reference back to an
// inspected ancestor opens again and again.
const AUTO_OPEN_LOOP = 'the panel opens the value inside itself forever (React error #185)';
const KNOWN_FAILURES = {
  primitives:
    'Chrome extension messaging is JSON: undefined keys are dropped, NaN and Infinity show as null',
  setWithNonCloneableValues: `a set entry that is not a primitive ${NAME_CRASH}`,
  setOfObjects: `a set entry that is not a primitive ${NAME_CRASH}`,
  mapObjectKeys: `an object map key ${NAME_CRASH}`,
  mapSymbolKeys: `a symbol map key ${NAME_CRASH}`,
  mapOtherPrimitiveKeys: 'a null map key crashes the panel (truncate(null) in DataItem)',
  cyclesMap: AUTO_OPEN_LOOP,
  cyclesInstance: AUTO_OPEN_LOOP,
  bigint:
    'BigInt can not be sent through Chrome extension messaging ("Could not serialize message")',
};

const RUN_KNOWN_FAILURES = process.env.INSPECT_KNOWN_FAILURES === '1';
const MAX_EXPANDS = 200;
const INSPECT_TIMEOUT = 5000;
const ENTRIES = '@@entries';
const TRIGGER = '[data-hook="ChangeDataViewerPopover"]';

// Fixed display rules. `row(...keys)` finds the row for a path under the fixture's `value`.
const DISPLAY_RULES = {
  primitives: row => {
    assert.equal(
      row('long').preview,
      JSON.stringify(`${LONG_STRING.slice(0, 200)}…`),
      'long strings are cut at 200 characters',
    );
  },
  specialObjects: row => {
    assert.equal(row('fn').preview, 'namedFn()', 'functions show as name()');
    assert.equal(row('instance').preview, 'Point{…}', 'class instances show as ClassName{…}');
  },
  throwingGetter: row => {
    assert.equal(row('bad').preview, 'SerializerError', 'a throwing getter shows SerializerError');
  },
  cyclesPlain: row => {
    const self = row('self');
    assert.isTrue(self.open, 'a value that refers to itself can be expanded');
    assert.deepEqual(
      self.childNames.slice().sort(),
      row().childNames.slice().sort(),
      'a value that refers to itself expands to the original object',
    );
  },
};

const samePath = (a, b) => a.length === b.length && a.every((k, i) => k === b[i]);

// A row's children are at `path + [key]`, or `path + ['@@entries', i, 1]` for map and set entries.
const isChildPath = (parent, child) =>
  child.length > parent.length &&
  parent.every((k, i) => k === child[i]) &&
  (child.length === parent.length + 1 ||
    (child.length === parent.length + 3 && child[parent.length] === ENTRIES));

const truncatedMatch = (shown, expected) =>
  shown === expected || (shown.endsWith('…') && expected.startsWith(shown.slice(0, -1)));

function previewMatches(preview, real) {
  if (real === undefined) return preview === 'undefined';
  if (typeof real === 'number') return preview === String(real);
  let parsed;
  try {
    parsed = JSON.parse(preview);
  } catch (e) {
    return false;
  }
  if (typeof real === 'string' && typeof parsed === 'string') return truncatedMatch(parsed, real);
  return parsed === real;
}

// Runs in the main page. Kept independent from serialize(): it only says which children a value
// has and what the primitive values are, never how the panel formats them.
// Installed as an init script, so it reads window.__mobx and window.__fixture only when called.
function installWalker() {
  const isMap = v => v instanceof Map || window.__mobx.isObservableMap(v);
  const isSet = v => v instanceof Set || window.__mobx.isObservableSet(v);

  const resolve = (path, rootLength) => {
    let real = window.__fixture;
    for (const key of path.slice(rootLength)) {
      real = key === '@@entries' ? [...real.entries()] : real[key];
    }
    return real;
  };

  const keyName = key =>
    key === null || ['string', 'number', 'boolean', 'undefined', 'symbol'].includes(typeof key)
      ? String(key)
      : null; // object keys: the walker can't tell the expected label

  const describe = (path, rootLength) => {
    try {
      resolve(path.slice(0, -1), rootLength);
    } catch (e) {
      return { belowThrowing: true }; // rows inside a SerializerError
    }
    let real;
    try {
      real = resolve(path, rootLength);
    } catch (e) {
      return { throws: true };
    }
    if (real === null || ['string', 'number', 'boolean', 'undefined'].includes(typeof real)) {
      return { kind: 'primitive', value: real };
    }
    if (typeof real !== 'object') return { kind: typeof real, childNames: [] };
    if (isMap(real)) {
      return { kind: 'map', childNames: [...real.keys()].map(keyName) };
    }
    if (isSet(real)) {
      return { kind: 'set', childNames: [...real.values()].map(keyName) };
    }
    if (Array.isArray(real)) return { kind: 'array', childNames: real.map((_, i) => String(i)) };
    return { kind: 'object', childNames: Object.keys(real) };
  };

  // Paths of the rows above `path` (map and set entries take 3 path segments).
  const ancestorPaths = (path, rootLength) => {
    const result = [path.slice(0, rootLength)];
    let i = rootLength;
    while (i < path.length) {
      i += path[i] === '@@entries' ? 3 : 1;
      if (i < path.length) result.push(path.slice(0, i));
    }
    return result;
  };

  // Expand a value that refers back to an ancestor only once, so cycles stay finite.
  const shouldExpand = (path, rootLength) => {
    try {
      const real = resolve(path, rootLength);
      const repeats = ancestorPaths(path, rootLength).filter(p => resolve(p, rootLength) === real);
      return repeats.length <= 1;
    } catch (e) {
      return true;
    }
  };

  window.__inspectWalker = { describe, shouldExpand };
}

describe('Inspecting values in the Changes tab', function test() {
  let mainPage;
  let devtoolPage;
  let teardown;
  let closePlayground;
  const pageErrors = [];
  this.timeout(100000);

  before(async () => {
    closePlayground = await startDevServer({ port: 8082, pages: ['inspect-fixtures'] });
    const result = await prepare({ initialUrl: 'http://localhost:8082/inspect-fixtures.html' });
    mainPage = result.mainWindowHandle;
    devtoolPage = result.devtoolWindowHandle;
    teardown = result.teardown;
    mainPage.on('pageerror', e => pageErrors.push(`page: ${e.message}`));
    devtoolPage.on('pageerror', e => pageErrors.push(`devtools: ${e.message}`));
    await mainPage.addInitScript(installWalker);
    // Recording is saved as a preference, so it stays on after the reloads below.
    await devtoolPage.locator('[data-hook="ButtonRecord"]').click();
    await devtoolPage.locator('text=Click to start recording').waitFor({ state: 'hidden' });
  });

  // Every case starts from fresh pages, so a crash or a stuck inspect can't leak into the next
  // case. Reload both: reloading only the devtools leaves the old backend subscriptions active,
  // and every change is then logged twice.
  beforeEach(async () => {
    await mainPage.reload();
    await devtoolPage.reload();
    await devtoolPage.locator('[data-test="MainMenu"]').waitFor();
    await devtoolPage.locator('text=Click to start recording').waitFor({ state: 'hidden' });
    pageErrors.length = 0;
  });

  after(async () => {
    if (closePlayground) closePlayground();
    if (teardown) await teardown();
  });

  const waitForInspectResults = async (popover, path) => {
    try {
      await popover
        .locator('[data-hook="Spinner"]')
        .first()
        .waitFor({ state: 'detached', timeout: INSPECT_TIMEOUT });
    } catch (e) {
      throw new Error(`No inspect result for ${path} (spinner still shown)`);
    }
  };

  // A row that needs an inspect round trip closes again right after the click and opens when
  // the result arrives.
  const waitForRowOpen = async (popover, path) => {
    try {
      await popover
        .locator(`li[data-path='${path}'] > div > [data-hook="DataItem-opener"][data-open="true"]`)
        .waitFor({ timeout: INSPECT_TIMEOUT });
    } catch (e) {
      throw new Error(`No inspect result for ${path} (row did not open)`);
    }
    await waitForInspectResults(popover, path);
  };

  // Breadth first: always expand the shallowest closed row.
  const expandAll = async (popover, rootLength) => {
    const skipped = new Set();
    for (let n = 0; n < MAX_EXPANDS; n += 1) {
      const closed = await popover.evaluate(
        el =>
          [...el.querySelectorAll('[data-hook="DataItem-opener"][data-open="false"]')]
            .map(opener => opener.closest('li').dataset.path)
            .sort((a, b) => JSON.parse(a).length - JSON.parse(b).length),
        null,
      );
      const candidates = closed.filter(p => !skipped.has(p));
      const allowed = await mainPage.evaluate(
        ({ paths, len }) => paths.map(p => window.__inspectWalker.shouldExpand(JSON.parse(p), len)),
        { paths: candidates, len: rootLength },
      );
      candidates.filter((p, i) => !allowed[i]).forEach(p => skipped.add(p));
      const next = candidates.find((p, i) => allowed[i]);
      if (!next) return;
      await popover.evaluate(
        (el, p) =>
          [...el.querySelectorAll('li[data-path]')]
            .find(li => li.dataset.path === p)
            .querySelector(':scope > div > [data-hook="DataItem-opener"]')
            .click(),
        next,
      );
      await waitForRowOpen(popover, next);
    }
    throw new Error(`Stopped after ${MAX_EXPANDS} expands`);
  };

  const collectRows = popover =>
    popover.evaluate(el =>
      [...el.querySelectorAll('li[data-path]')].map(li => {
        const head = li.firstElementChild;
        const opener = head.querySelector(':scope > [data-hook="DataItem-opener"]');
        return {
          path: JSON.parse(li.dataset.path),
          name: head.querySelector(':scope > [data-hook="DataItem-name"]').textContent.slice(0, -1),
          preview: head.querySelector(':scope > [data-hook="DataItem-preview"]').textContent,
          open: Boolean(opener) && opener.dataset.open === 'true',
        };
      }),
    );

  const compareWithRealObjects = async (rows, rootPath) => {
    // The popover root has no row of its own; treat it as an expanded row.
    const all = [{ path: rootPath, name: '(root)', preview: '', open: true }, ...rows];
    all.forEach(row => {
      row.childNames = rows.filter(r => isChildPath(row.path, r.path)).map(r => r.name);
    });
    const expected = await mainPage.evaluate(
      ({ paths, len }) => paths.map(p => window.__inspectWalker.describe(p, len)),
      { paths: all.map(r => r.path), len: rootPath.length },
    );

    const problems = [];
    all.forEach((row, i) => {
      const exp = expected[i];
      const where = JSON.stringify(row.path.slice(rootPath.length));
      if (exp.belowThrowing) return;
      if (exp.throws) {
        if (row.preview !== 'SerializerError')
          problems.push(`${where}: getter throws, shown "${row.preview}"`);
        return;
      }
      if (row.preview === 'SerializerError') problems.push(`${where}: SerializerError`);
      if (exp.kind === 'primitive') {
        if (!previewMatches(row.preview, exp.value)) {
          problems.push(`${where}: shown ${row.preview}, real value ${String(exp.value)}`);
        }
        return;
      }
      if (!row.open) return;
      const shown = row.childNames;
      const real = exp.childNames;
      const fail = msg => problems.push(`${where} (${exp.kind}): ${msg}`);
      if (exp.kind === 'object') {
        const a = shown.slice().sort();
        const b = real.slice().sort();
        if (!samePath(a, b)) fail(`keys ${JSON.stringify(a)}, real ${JSON.stringify(b)}`);
      } else if (exp.kind === 'set' && shown.length !== real.length) {
        fail(`${shown.length} entries, real ${real.length}`);
      } else if (shown.length !== real.length) {
        fail(`children ${JSON.stringify(shown)}, real ${JSON.stringify(real)}`);
      } else {
        shown.forEach((name, j) => {
          if (real[j] === null) {
            if (!name) fail(`entry ${j} has no name`);
          } else if (!truncatedMatch(name, real[j])) {
            fail(`child ${j} named "${name}", real "${real[j]}"`);
          }
        });
      }
    });
    assert.deepEqual(problems, [], 'panel differs from the real objects');
  };

  const showCase = async name => {
    await mainPage.locator('select').selectOption(name);
    await mainPage.locator('button', { hasText: 'mutate' }).click();
    await devtoolPage.locator(`${TRIGGER}[data-path='["object"]']`).waitFor();
  };

  // Opens a value popover and waits for its first inspect result.
  const openPopover = async trigger => {
    const rootPath = JSON.parse(await trigger.getAttribute('data-path'));
    await trigger.click();
    const popover = devtoolPage.locator('[data-hook="Popover"]');
    await popover.locator('[data-hook="Spinner"], li[data-path]').first().waitFor();
    await waitForInspectResults(popover, JSON.stringify(rootPath));
    return { popover, rootPath };
  };

  const closePopover = async () => {
    await devtoolPage.keyboard.press('Escape');
    await devtoolPage.locator('[data-hook="Popover"]').waitFor({ state: 'detached' });
  };

  const checkCase = async name => {
    await showCase(name);
    // Expand the `mutate` log item and use the popover of a nested change: a click inside the
    // popover of the top-level item also toggles that item (see the known failure test below).
    await devtoolPage.getByText('mutate', { exact: true }).click();
    const trigger = devtoolPage.locator(`${TRIGGER}[data-path^='["children"']`).first();
    await trigger.waitFor();

    const { popover, rootPath } = await openPopover(trigger);
    await expandAll(popover, rootPath.length);
    const rows = await collectRows(popover);
    assert.deepEqual(pageErrors, [], 'uncaught errors');
    await compareWithRealObjects(rows, rootPath);
    if (DISPLAY_RULES[name]) {
      DISPLAY_RULES[name]((...keys) => {
        const path = rootPath.concat('value', keys);
        const found = rows.find(r => samePath(r.path, path));
        assert.ok(found, `row ${JSON.stringify(keys)} should be shown`);
        const childNames = rows.filter(r => isChildPath(path, r.path)).map(r => r.name);
        return { ...found, childNames };
      });
    }
    await closePopover();
    assert.deepEqual(pageErrors, [], 'uncaught errors');
    assert.isTrue(
      await devtoolPage.locator('[data-test="MainMenu"]').isVisible(),
      'devtools UI is still shown',
    );
  };

  Object.keys(cases).forEach(name => {
    const known = KNOWN_FAILURES[name];
    const define = known && !RUN_KNOWN_FAILURES ? it.skip : it;
    define(known ? `${name} (known failure: ${known})` : name, async () => {
      try {
        await checkCase(name);
      } catch (e) {
        // Timeouts often come from an earlier uncaught error: show it with the failure.
        if (pageErrors.length && !e.message.includes('uncaught errors')) {
          e.message += `\nUncaught errors:\n${pageErrors.join('\n')}`;
        }
        throw e;
      }
    });
  });

  // Known failure: React events bubble through the popover portal to the log item head, so a
  // click inside the value popover of an action toggles the action's log item. Reopening the
  // item loads its details, which replace the inspected value with an uninspected one, and the
  // popover then shows a spinner forever.
  (RUN_KNOWN_FAILURES ? it : it.skip)(
    'a click inside a value popover does not toggle the log item behind it (known failure)',
    async () => {
      await showCase('primitives');
      const { popover } = await openPopover(
        devtoolPage.locator(`${TRIGGER}[data-path='["object"]']`),
      );
      const nested = devtoolPage.locator(`${TRIGGER}[data-path^='["children"']`);
      const nestedBefore = await nested.count();
      await popover
        .locator(`li[data-path='["object","value"]'] [data-hook="DataItem-opener"]`)
        .click();
      await devtoolPage.waitForTimeout(1000);
      assert.equal(await nested.count(), nestedBefore, 'log item stays as it was');
      assert.equal(
        await popover
          .locator(`li[data-path='["object","value"]'] [data-hook="DataItem-opener"]`)
          .getAttribute('data-open'),
        'true',
        'value is expanded',
      );
      await closePopover();
    },
  );
});
