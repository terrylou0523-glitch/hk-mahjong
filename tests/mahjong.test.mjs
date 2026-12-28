import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script, createContext, runInContext } from 'node:vm';
import { setImmediate as tick } from 'node:timers/promises';
import { webcrypto } from 'node:crypto';

// Run the actual inline application and its click handlers with an in-memory DOM.
// Replace CDN imports and Firebase I/O, so the suite never talks to live rooms.
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const source = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const app = new Script(source.replace(/^\s*import .*$/gm, ''), { filename: 'index.html' });

function storage() {
  const values = new Map();
  return {
    setItem: (k, v) => values.set(k, String(v)),
    getItem: k => values.get(k) ?? null,
    removeItem: k => values.delete(k)
  };
}

async function setup(connection, room = '') {
  const elements = new Map(), messages = [], commits = [], listeners = [];
  const element = id => {
    if (!elements.has(id)) {
      elements.set(id, {
        style: {}, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        setAttribute() {}, addEventListener(event, callback) { this[event] = callback; }
      });
    }
    return elements.get(id);
  };
  Object.defineProperty(element('toastText'), 'textContent', { set(v) { messages.push(v); } });
  const sandbox = createContext({
    window: {
      location: new URL('https://example.test/' + (room ? '?room=' + room : '')),
      crypto: webcrypto,
      addEventListener(event, callback) { this[event] = callback; }
    },
    document: { getElementById: element, addEventListener() {}, querySelectorAll: () => [] },
    URL, URLSearchParams, TextEncoder, localStorage: storage(), sessionStorage: storage(),
    setTimeout() {}, clearTimeout() {},
    initializeApp() {}, getFirestore() {}, doc() {}, collection() {}, query() {},
    orderBy() {}, limit() {}, serverTimestamp() {},
    onSnapshot(_, ...args) { listeners.push(args.at(-2)); return () => {}; },
    writeBatch: () => ({
      set() {}, update() {}, delete() {},
      commit() { return new Promise((resolve, reject) => commits.push({ resolve, reject })); }
    }),
    ...connection?.sdk
  });
  const run = code => runInContext(code, sandbox);
  await app.runInContext(sandbox);
  if (!connection) run(`
    getOtpForRev = async () => "stub";
    deriveHostKeyFromPasscode = async () => "stub";
    state = DEFAULT_STATE("MJ-TESTROOM2345", "stub", "host");
    isRealHost = true;
    currentRev = 1;
    syncStatus = "connected";
  `);
  return { element, messages, commits, listeners, run, connection };
}

for (const [button, success] of [
  ['confirmRecordBtn', '已入數並同步至房間'],
  ['confirmSeatSwapBtn', '已更新執位／換人並同步至房間']
]) {
  test(button + ': only acknowledge after Firestore confirms', async () => {
    const { element, messages, commits, run } = await setup();
    element(button).click();
    await tick();
    assert.equal(commits.length, 1);
    assert.match(messages.at(-1), /等候確認/);
    assert.ok(!messages.includes(success));
    assert.match(element('modalSyncStatus').textContent, /待確認/);
    assert.doesNotMatch(element('headerSyncDot').className, /bg-emerald/);
    commits[0].resolve();
    await run('syncQueue');
    assert.equal(messages.at(-1), success);
    assert.match(element('headerSyncDot').className, /bg-emerald/);
  });

  test(button + ': a failed commit never announces success', async () => {
    const { element, messages, commits, run } = await setup();
    element(button).click();
    await tick();
    commits[0].reject(new Error('offline'));
    await run('syncQueue');
    assert.ok(!messages.includes(success));
    assert.match(messages.at(-1), /同步失敗/);
    assert.match(element('modalSyncStatus').textContent, /同步受阻/);
    assert.match(element('headerSyncDot').className, /bg-rose/);
  });
}

test('queued writes stay pending until the last one finishes', async () => {
  const { element, messages, commits, run } = await setup();
  element('confirmRecordBtn').click();
  element('confirmSeatSwapBtn').click();
  await tick();
  assert.equal(commits.length, 1);
  assert.match(element('modalSyncStatus').textContent, /2 項待確認/);
  commits[0].resolve();
  await tick();
  assert.equal(commits.length, 2);
  assert.ok(!messages.some(m => m.includes('並同步')));
  assert.match(element('modalSyncStatus').textContent, /1 項待確認/);
  commits[1].resolve();
  await run('syncQueue');
  assert.equal(messages.at(-1), '已更新執位／換人並同步至房間');
});

test('waiting on the old room cannot block or acknowledge a new room', async () => {
  const { element, messages, commits, run } = await setup();
  element('confirmRecordBtn').click();
  await tick();
  const oldRoom = run('syncQueue');
  const reset = element('confirmResetBtn').click();
  await tick();
  assert.equal(commits.length, 2);
  commits[1].resolve();
  await reset;
  const lastMessage = messages.at(-1);
  assert.match(lastMessage, /已重開新雀局/);
  commits[0].resolve();
  await oldRoom;
  assert.equal(messages.at(-1), lastMessage);
  assert.equal(run('currentRev'), 1);
  assert.equal(run('state.rounds.length'), 0);
});

test('count only seated hands including false wins, honour legacy and previous seats, recalculate after undo', async () => {
  const { element, run } = await setup();
  run(`
    state.players = sanitizePlayers(Array(6).fill({}));
    state.seatPlayerIds = [5, 1, 2, 3];
    state.rounds = sanitizeRounds([
      { winnerId: 0, discarderId: 1 },
      { winnerId: 4, discarderId: 1, seatPlayerIds: [4, 1, 2, 3] },
      { winnerId: 2, discarderId: 4, prevMeta: { seatPlayerIds: [4, 1, 2, 3] } },
      { mode: 'false', falsePlayerId: 1, seatPlayerIds: [0, 1, 2, 3] }
    ], 6);
    renderStatsTab(computeAnalytics());
  `);
  const stats = structuredClone(run('computeAnalytics().stats'));
  assert.deepEqual(stats.map(s => s.handsPlayed), [2, 4, 4, 4, 2, 0]);
  const rows = element('detailedStatsBody').innerHTML.split('</tr>');
  assert.match(rows[0], /上陣 2 鋪[\s\S]*50%/);
  assert.match(rows[4], /上陣 2 鋪[\s\S]*50%[\s\S]*50%/);
  assert.match(rows[5], /上陣 0 鋪/);
  assert.doesNotMatch(rows[5], /\d+%/);
  element('undoBtn').click();
  assert.equal(run('computeAnalytics().stats[0].handsPlayed'), 1);
});

test('rounds arriving before a larger roster preserve player IDs and balances', async () => {
  const { run, listeners } = await setup();
  run('isRealHost = false; subscribeRoom(state.roomCode)');
  const hand = { seatPlayerIds: [4, 1, 2, 3], winnerId: 4, discarderId: 1, deltas: [0, -8, 0, 0, 8] };
  listeners[1]({ docs: [{ data: () => hand }] });
  await listeners[0]({ exists: () => true, data: () => ({ players: Array(5).fill({}), rev: 2 }) });
  const { stats, totals } = structuredClone(run('computeAnalytics()'));
  assert.equal(stats[4].wins, 1);
  assert.equal(stats[0].handsPlayed, 0);
  assert.deepEqual(totals, hand.deltas);
});

// Independent oracle: eliminate one open balance by combining with an opposite balance.
function minimum(open) {
  if (open.length === 0) return 0;
  const [first, ...rest] = open;
  let best = Infinity;
  for (const [i, amount] of rest.entries()) {
    if (amount * first >= 0) continue;
    const next = [...rest];
    next[i] += first;
    best = Math.min(best, 1 + minimum(next.filter(Boolean)));
  }
  return best;
}

test('exact settlement for the five-player regression, including WhatsApp', async () => {
  const { run, element } = await setup();
  run(`
    state.players = sanitizePlayers(Array(5).fill({}));
    state.rounds = [{ deltas: [24, 16, -16, -16, -8] }];
    const { totals, stats } = computeAnalytics();
    renderSettlementTab(totals, stats);
  `);
  assert.equal(run('computeSettlements(totals).length'), 3);
  assert.equal(element('whatsappPreview').textContent.match(/➡/g).length, 3);
  assert.equal(element('settlementList').innerHTML.match(/arrow-right/g).length, 3);
});

test('minimum direct transfers for 4–8 players, including ties and zero balances', async () => {
  const settle = (await setup()).run('computeSettlements');
  assert.equal(settle([8, -8, 4, 0]), null, 'incomplete ledger must not suggest a partial payment');
  assert.equal(settle([0, 0, 0, 0]).length, 0);
  let seed = 42;
  for (let count = 4; count <= 8; count++) {
    for (let i = 0; i < 50; i++) {
      const balances = Array.from({ length: count - 1 }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return (seed % 17) - 8;
      });
      balances.push(-balances.reduce((a, b) => a + b, 0) || 0);
      const open = [...balances];
      const plan = settle(balances);
      assert.equal(plan.length, minimum(balances.filter(Boolean)), JSON.stringify(balances));
      for (const { from, to, amount } of plan) {
        assert.ok(Number.isSafeInteger(amount) && amount > 0 && open[from] <= -amount && open[to] >= amount);
        open[from] += amount;
        open[to] -= amount;
      }
      assert.ok(open.every(v => v === 0));
    }
  }
});

test('failed first write invalidates queued edits based on the unconfirmed state', async () => {
  const { element, messages, commits, run } = await setup();
  element('confirmRecordBtn').click();
  element('confirmSeatSwapBtn').click();
  await tick();
  commits[0].reject(new Error('write failed'));
  await run('syncQueue');
  assert.equal(commits.length, 1);
  assert.equal(run('pendingWrites'), 0);
  assert.match(messages.at(-1), /同步失敗/);
  assert.ok(!messages.some(m => m.includes('並同步')));
  assert.match(element('modalSyncStatus').textContent, /同步受阻/);
});

// Separate JS contexts share only the document store. Explicit snapshot delivery makes
// network delays, reconnects and the two possible listener orders reproducible.
function connect(records) {
  const streams = new Map();
  const ref = (_, ...parts) => parts.join('/');
  return {
    callback: kind => streams.get(kind).next,
    sdk: {
      doc: ref, collection: ref, query: path => path,
      onSnapshot(path, ...args) {
        assert.equal(args[0].includeMetadataChanges, true, 'listen for cache-to-server transitions');
        const kind = path.endsWith('/rounds') ? 'rounds' : 'room';
        streams.set(kind, { path, next: args.at(-2), fail: args.at(-1) });
        return () => streams.delete(kind);
      },
      writeBatch() {
        const batch = new Map();
        return {
          set(path, data) { batch.set(path, structuredClone(data)); },
          update(path, data) {
            assert.ok(records.has(path), 'update must target an existing document');
            batch.set(path, { ...records.get(path), ...structuredClone(data) });
          },
          delete(path) { batch.set(path, null); },
          async commit() {
            for (const [path, data] of batch) {
              if (data === null) records.delete(path);
              else records.set(path, data);
            }
          }
        };
      }
    },
    async deliver(kind, fromCache = false) {
      const { next, path } = streams.get(kind);
      const metadata = { fromCache, hasPendingWrites: false };
      if (kind === 'room') {
        return next({ exists: () => records.has(path), data: () => structuredClone(records.get(path)), metadata });
      }
      const docs = [...records].filter(([key]) => key.startsWith(path + '/'))
        .map(([, hand]) => ({ data: () => structuredClone(hand) }));
      return next({ docs, metadata });
    },
    async refresh(roundsFirst = false) {
      await this.deliver(roundsFirst ? 'rounds' : 'room');
      await this.deliver(roundsFirst ? 'room' : 'rounds');
    },
    fail(kind) {
      const { fail } = streams.get(kind);
      streams.delete(kind);
      fail(new Error('stream stopped'));
    }
  };
}

async function createRoom(nViewers) {
  const records = new Map();
  const host = await setup(connect(records));
  host.element('setupFillDefaultBtn').click();
  await host.element('setupStartRoomBtn').click();
  const code = host.run('state.roomCode');
  assert.ok(records.has('rooms/' + code), 'the host must create the room');
  await host.connection.refresh();
  const viewers = await Promise.all(Array.from({ length: nViewers }, () => setup(connect(records), code)));
  return { host, viewers };
}

test('four devices agree after scoring, substitution, a missed update, reconnect and undo', async () => {
  const { host, viewers } = await createRoom(3);
  const [a, b, c] = viewers;
  const devices = [host, ...viewers];
  await Promise.all(viewers.map((v, i) => v.connection.refresh(i % 2 === 1)));
  for (const d of devices) d.element('viewerQuickStatsBtn').click();
  for (const viewer of viewers) {
    assert.equal(viewer.element('roleLabel').textContent, '觀戰唯讀');
    assert.doesNotMatch(viewer.element('seatSlot0').innerHTML, /data-win-player/);
    viewer.element('confirmRecordBtn').click();
    assert.equal(viewer.run('pendingWrites'), 0);
  }
  function check(clients, ids, totals, played) {
    for (const d of clients) {
      assert.deepEqual(structuredClone(d.run('state.rounds.map(r => r.id)')), ids);
      assert.deepEqual(structuredClone(d.run('computeAnalytics().totals')), totals);
      assert.deepEqual(structuredClone(d.run('computeAnalytics().stats.map(p => p.handsPlayed)')), played);
      assert.equal(d.element('totalHandsLabel').textContent, ids.length);
      assert.equal(d.element('whatsappPreview').textContent, host.element('whatsappPreview').textContent);
      assert.equal(d.element('detailedStatsBody').innerHTML, host.element('detailedStatsBody').innerHTML);
      assert.equal(d.element('settlementList').innerHTML, host.element('settlementList').innerHTML);
    }
  }

  host.element('confirmRecordBtn').click();
  await host.run('syncQueue');
  await Promise.all(devices.map(d => d.connection.refresh()));
  check(devices, ['r_1'], [8, -8, 0, 0], [1, 1, 1, 1]);

  // C is offline. The host queues a substitution and a hand without waiting in between.
  host.element('newPlayerNameInput').value = '第五位';
  host.run("newPlayerTargetSeat = '0'");
  host.element('confirmAddPlayerBtn').click();
  host.run('openRecordModal(4)');
  host.element('confirmRecordBtn').click();
  await host.run('syncQueue');
  await Promise.all([a.connection.refresh(), b.connection.refresh(true)]);
  check([host, a, b], ['r_1', 'r_2'], [8, -16, 0, 0, 8], [1, 2, 2, 2, 1]);
  assert.equal(c.element('totalHandsLabel').textContent, 1);
  c.element('manualReconnectBtn').click();
  await c.connection.refresh(true);
  assert.match(c.element('seatSlot0').innerHTML, /第五位/);
  check(devices, ['r_1', 'r_2'], [8, -16, 0, 0, 8], [1, 2, 2, 2, 1]);

  host.element('undoBtn').click();
  await host.run('syncQueue');
  await Promise.all(devices.map(d => d.connection.refresh()));
  check(devices, ['r_1'], [8, -8, 0, 0, 0], [1, 1, 1, 1, 0]);
  host.element('confirmRecordBtn').click();
  await host.run('syncQueue');
  await Promise.all(devices.map(d => d.connection.refresh(true)));
  check(devices, ['r_1', 'r_3'], [8, -16, 0, 0, 8], [1, 2, 2, 2, 1]);
});

test('a broken rounds stream cannot report success while room metadata keeps arriving', async () => {
  const { host, viewers: [viewer] } = await createRoom(1);
  const { element, connection } = viewer;
  await connection.refresh();
  connection.fail('rounds');
  host.element('confirmRecordBtn').click();
  await host.run('syncQueue');
  await connection.deliver('room');
  assert.equal(element('totalHandsLabel').textContent, 0);
  assert.match(element('modalSyncStatus').textContent, /同步受阻/);
  assert.match(element('headerSyncDot').className, /bg-rose/);
  element('manualReconnectBtn').click();
  await connection.deliver('room');
  assert.doesNotMatch(element('headerSyncDot').className, /bg-emerald/);
  await connection.deliver('rounds');
  assert.equal(element('totalHandsLabel').textContent, 1);
  assert.match(element('headerSyncDot').className, /bg-emerald/);
});

test('a cache-only snapshot cannot confirm a live room', async () => {
  const { viewers: [viewer] } = await createRoom(1);
  const { element, connection } = viewer;
  await connection.deliver('room', true);
  await connection.deliver('rounds', true);
  assert.doesNotMatch(element('headerSyncDot').className, /bg-emerald/);
  await connection.deliver('rounds');
  assert.doesNotMatch(element('headerSyncDot').className, /bg-emerald/);
  await connection.deliver('room');
  assert.match(element('headerSyncDot').className, /bg-emerald/);
});

test('going online retries a failed listener and ignores late events from the old subscription', async () => {
  const { host, viewers: [viewer] } = await createRoom(1);
  const { element, connection, run } = viewer;
  await connection.refresh();
  const late = connection.callback('rounds');
  connection.fail('rounds');
  run('window.online()');
  host.element('confirmRecordBtn').click();
  await host.run('syncQueue');
  await connection.refresh(true);
  late({ docs: [], metadata: { fromCache: true } });
  assert.equal(element('totalHandsLabel').textContent, 1);
  assert.match(element('headerSyncDot').className, /bg-emerald/);
});
