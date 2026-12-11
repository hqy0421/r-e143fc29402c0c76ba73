import assert from 'node:assert/strict';
import { test } from 'node:test';
import { settings, findSentence, defaultSentence } from '../edition/catalog.mjs';
import { Notes } from '../edition/notes.mjs';
import { collectCosts, classifyBuild } from '../experiments/resources.mjs';
import { checkDelivery, checkCapture, checkRead } from '../experiments/budgets.mjs';
import { compareRecords } from '../evidence/compare.mjs';
import { assessRecord, createRecord, parseRecord } from '../evidence/bundle.mjs';
import { proofHtml } from '../evidence/paper.mjs';
import { ReaderStore } from '../recovery/storage.mjs';
import { makePlate, plateType } from '../server/specimens.mjs';

test('catalog changes the sentence instance without changing its reading identifier', () => {
  assert.deepEqual(settings({ edition: 'absent', measure: 'narrow' }), {
    edition: 'morning', measure: 'narrow', profile: 'quick',
  });
  const original = findSentence('morning', 'mark');
  const revision = findSentence('revised', 'mark');
  assert.equal(original.section, 'sounding');
  assert.equal(defaultSentence('revised', original.section).id, 'drift');
  assert.notEqual(original.text, revision.text);
});

test('annotation insertion and resolution preserve its source quotation', () => {
  let saved;
  const book = new Notes(null, notes => { saved = structuredClone(notes); });
  const result = book.add({
    edition: 'revised', sentence: 'mark', kind: 'line', text: ' 调全宽 ', time: 1000,
  });
  assert.equal(saved[0].text, '调全宽');
  assert.equal(result.item.quoted, findSentence('revised', 'mark').text);
  assert.equal(book.forEdition('morning').length, 0);
  assert.equal(book.resolve(result.item.id, true), true);
  assert.equal(saved[0].resolved, true);
  assert.equal(book.add({ edition: 'revised', sentence: 'mark', kind: 'line', text: ' ' }).error, '请填写一条不超过 240 字的批注。');
});

test('separates transfer of the optional module from image transfer and checks delivery limits', () => {
  const rows = [
    { path: '/chunks/plate.mjs', asset: 'module', end: 101, transfer: 500, ms: 40 },
    { path: '/plates/fog.svg', asset: 'plate', end: 1701, transfer: 700, ms: 1600 },
    { path: '/plates/tide.svg', asset: 'plate', end: 30, transfer: 800, ms: 10 },
  ];
  const cost = collectCosts(rows, 100);
  assert.deepEqual([cost.entries.length, cost.moduleBytes, cost.plateBytes], [2, 500, 700]);
  assert.equal(checkDelivery(cost).pass, false);
  assert.deepEqual(classifyBuild({
    'chunks/plate.mjs': { loading: 'on demand', bytes: 480, gzip: 195 },
    'chunks/ruler.mjs': { loading: 'on demand', bytes: 300, gzip: 140 },
  }, rows).map(item => item.requested), [true, false]);
});

function sampleRecord() {
  const run = {
    id: 'local-proof', name: '核样甲', startedAt: 3000, endedAt: 4000,
    condition: { edition: 'morning', measure: 'wide', profile: 'quick', viewport: [650, 500] },
    events: [{ kind: 'pageshow' }],
    capture: { area: 1, frames: 2, edition: 'morning', sentence: 'mark', section: 'sounding',
      text: '刻度 < 80', viewport: [650, 500], measure: 'wide', geometry: [0, 90, 500, 55], notes: [] },
  };
  return createRecord({ run, cost: collectCosts([], 0), options: { edition: 'morning' }, now: 4000 });
}

test('paper files preserve quotation text and review requires a usable sample', () => {
  const record = sampleRecord();
  assert.equal(assessRecord(record).pass, true);
  assert.match(proofHtml(record), /刻度 &lt; 80/);
  assert.equal(parseRecord(JSON.stringify(record)).record.id, 'local-proof');
  assert.equal(assessRecord({ ...record, proof: null }).pass, false);
  assert.equal(checkCapture({ area: 0.42, frames: 5 }).pass, false);
  assert.equal(checkRead({ startedAt: 0, events: [] }, 699).pass, false);
});

test('paper names the source reader and flags unregistered legacy files', () => {
  const record = sampleRecord();
  const page = proofHtml({
    ...record,
    source: { reader: 'reader-a1b2c3d4', edition: 'revised', label: '晨刊复校', recordedAt: 4000 },
  });
  assert.match(page, /<h2>取样正文<\/h2>/);
  assert.match(page, /<blockquote>刻度 &lt; 80<\/blockquote>/);
  assert.match(page, /交接编号 local-proof/);
  assert.match(page, /来源读页：晨刊复校 · 读页 reader-a/);
  const legacy = proofHtml({ ...sampleRecord(), source: null });
  assert.match(legacy, /来源读页：未登记 · 来源待核/);
});

test('closed sample comparison associates conditions and geometry from each record', () => {
  const left = sampleRecord();
  const right = structuredClone(left);
  right.id = 'second';
  right.condition.measure = 'narrow';
  right.proof.geometry[1] = 115;
  right.time[1] += 100;
  const result = compareRecords(left, right);
  assert.deepEqual(result.different, ['版宽']);
  assert.equal(result.delta, 100);
  assert.equal(result.drift.offset, 25);
});

test('record retention and dedicated reader settings occupy distinct stores', () => {
  const make = () => {
    const contents = new Map();
    return { getItem: key => contents.get(key) ?? null, setItem: (key, val) => contents.set(key, val) };
  };
  const local = make();
  const one = new ReaderStore(make(), local);
  const two = new ReaderStore(make(), local);
  one.saveSession('settings', { edition: 'revised' });
  assert.equal(two.readSession('settings'), null);
  assert.equal(one.commit(sampleRecord()), true);
  assert.equal(two.latest().id, 'local-proof');
});

test('each reader shelf lists only its own sealed records', () => {
  const make = () => {
    const contents = new Map();
    return { getItem: key => contents.get(key) ?? null, setItem: (key, val) => contents.set(key, val) };
  };
  const local = make();
  const morning = new ReaderStore(make(), local);
  const evening = new ReaderStore(make(), local);
  const first = morning.claimReader('instance-a', 'navigate');
  const second = evening.claimReader('instance-b', 'navigate');
  assert.notEqual(first, second);
  morning.commit({ ...sampleRecord(), id: 'm-record', source: { reader: first } });
  evening.commit({ ...sampleRecord(), id: 'e-record', source: { reader: second } });
  assert.deepEqual(morning.shelf(first).map(row => row.id), ['m-record']);
  assert.deepEqual(evening.shelf(second).map(row => row.id), ['e-record']);
  assert.equal(morning.latest(first).id, 'm-record');
});

test('a duplicated reader tab is issued its own identity while a reload is not', () => {
  const make = () => {
    const contents = new Map();
    return { getItem: key => contents.get(key) ?? null, setItem: (key, val) => contents.set(key, val) };
  };
  const local = make();
  const original = new ReaderStore(make(), local);
  const reader = original.claimReader('tab-1', 'navigate');
  // A duplicated tab copies sessionStorage, holding the same reader id.
  const copiedSession = make();
  copiedSession.setItem('tlp:reader', JSON.stringify(reader));
  const copy = new ReaderStore(copiedSession, local);
  const copyReader = copy.claimReader('tab-2', 'navigate');
  assert.notEqual(copyReader, reader);
  // A reload re-enters the same reader.
  const reload = new ReaderStore(copiedSession, local);
  assert.equal(reload.claimReader('tab-2', 'reload'), copyReader);
});

test('plate endpoints select only the three local test specimens', () => {
  assert.equal(plateType('/plates/dusk.svg'), 'dusk');
  assert.equal(plateType('/plates/future.svg'), null);
  assert.match(makePlate('dusk'), /viewBox="0 0 920 420"/);
  assert.notEqual(makePlate('dusk'), makePlate('tide'));
});

