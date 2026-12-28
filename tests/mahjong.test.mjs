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

async function setup() {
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
    window: { location: new URL('https://example.test/'), crypto: webcrypto, addEventListener() {} },
    document: { getElementById: element, addEventListener() {}, querySelectorAll: () => [] },
    URL, URLSearchParams, setTimeout() {}, clearTimeout() {},
    initializeApp() {}, getFirestore() {}, doc() {}, collection() {}, query() {},
    orderBy() {}, limit() {}, serverTimestamp() {},
    onSnapshot(_, callback) { listeners.push(callback); return () => {}; },
    writeBatch: () => ({
      set() {}, update() {}, delete() {},
      commit() { return new Promise((resolve, reject) => commits.push({ resolve, reject })); }
    })
  });
  const run = code => runInContext(code, sandbox);
  await app.runInContext(sandbox);
  run(`
    getOtpForRev = async () => "stub";
    deriveHostKeyFromPasscode = async () => "stub";
    state = DEFAULT_STATE("MJ-TESTROOM2345", "stub", "host");
    isRealHost = true;
    currentRev = 1;
    syncStatus = "connected";
  `);
  return { element, messages, commits, listeners, run };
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
