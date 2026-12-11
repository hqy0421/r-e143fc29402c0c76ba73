import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startServer } from '../server/http.mjs';
import { launch } from './cdp.mjs';

const legacyFile = fileURLToPath(new URL('./legacy.json', import.meta.url));

test('run a sample, load distinct optional chunks, traverse a local entry and review its saved proof', { timeout: 35000 }, async () => {
  const server = await startServer({ port: 0 });
  let browser;
  try {
    browser = await launch();
    const session = await browser.context();
    const page = await session.page();
    await page.go(server.origin);
    await page.ready();
    assert.equal(await page.text('h1'), '排版往返实验台');
    assert.deepEqual(await page.js('performance.getEntriesByType("resource").filter(e=>e.name.includes("/chunks/")).map(e=>e.name)'), []);
    await page.click('#begin-run');
    await page.click('#toggle-ruler');
    await page.wait('document.querySelector(".ruler")?.dataset.measuredWidth', 'calibrated ruler');
    await page.click('#load-plate');
    await page.wait('document.querySelector("#plate-holder img")?.naturalWidth === 920', 'decoded plate');
    await page.wait('performance.getEntriesByType("resource").filter(e=>e.name.includes("/chunks/")).length === 2');
    await page.click('[data-jump="sounding"]');
    await page.click('#mark-place');
    await page.click('[data-jump="register"]');
    await page.click('#return-place');
    await page.wait('document.querySelector("#frame-status").textContent.includes("100%")', 'settled selected sentence');
    await page.click('#capture-frame');
    assert.match(await page.text('#desk-message'), /已保存取样/);
    await page.click('#finish-run');

    const original = await page.js('JSON.parse(localStorage.getItem("tlp:records")).at(-1)');
    assert.equal(original.proof.sentence, 'drift');
    assert.equal(original.proof.plate.plate, 'fog');

    await page.click('a[href="/archive"]');
    await page.wait('location.pathname === "/archive" && document.querySelector("#return-reader")', 'local detour');
    await page.click('#return-reader');
    await page.ready();
    await page.wait('document.querySelector("#return-banner").textContent.includes("资料室")', 'native pageshow captured return');
    const events = await page.js('Array.from(document.querySelectorAll("#timeline-list details pre"), pre => JSON.parse(pre.textContent))');
    assert.ok(events.some(event => event.kind === 'pageshow' && event.trusted && typeof event.detail.persisted === 'boolean'));

    const other = await session.page();
    await other.go(server.origin + '/review?record=' + original.id);
    await other.wait('document.querySelector("#review-output")?.dataset.recordId');
    assert.equal(await other.text('#review-verdict'), '可交接');
    assert.match(browser.version.product, /(Chrome|Edge)\//);
    await session.close();
  } finally {
    await browser?.close();
    await server.close();
  }
});

test('switch active Chromium tabs and collect the native hidden and visible states', { timeout: 35000 }, async () => {
  const server = await startServer({ port: 0 });
  let browser;
  try {
    browser = await launch();
    const session = await browser.context();
    const reader = await session.page();
    const other = await session.page();
    await reader.go(server.origin);
    await other.go(server.origin + '/reference');
    await reader.activate();
    await reader.ready();
    await reader.wait('document.visibilityState === "visible"');
    await reader.click('#begin-run');
    await other.activate();
    await reader.wait('document.visibilityState === "hidden"');
    await reader.activate();
    await reader.wait('document.visibilityState === "visible"');
    await reader.wait('document.querySelector("#visibility-count").textContent.includes("离开 1 次 · 回到 1 次")');
    const events = await reader.js('Array.from(document.querySelectorAll("#timeline-list details pre"), el=>JSON.parse(el.textContent))');
    assert.ok(events.some(row => row.kind === 'visibilitychange' && row.state === 'hidden' && row.trusted));
    assert.ok(events.some(row => row.kind === 'visibilitychange' && row.state === 'visible' && row.trusted));
    await session.close();
  } finally {
    await browser?.close();
    await server.close();
  }
});


test('two reader pages keep separate handover shelves and open the record they selected', { timeout: 35000 }, async () => {
  const seal = async (page, edition) => {
    await page.value('#edition-option', edition);
    await page.click('#begin-run');
    await page.js('new Promise(resolve => setTimeout(resolve, 750))');
    await page.click('#finish-run');
    return page.js('JSON.parse(localStorage.getItem("tlp:records")).at(-1)');
  };
  const server = await startServer({ port: 0 });
  let browser;
  try {
    browser = await launch();
    const session = await browser.context();
    const morning = await session.page();
    await morning.go(server.origin);
    await morning.ready();
    const first = await seal(morning, 'morning');

    const evening = await session.page();
    await evening.go(server.origin);
    await evening.ready();
    const second = await seal(evening, 'evening');

    assert.notEqual(first.source.reader, second.source.reader);
    assert.equal(first.source.label, '晨刊初校');
    assert.equal(second.source.label, '夜刊校样');

    await morning.click('[data-tab="handover"]');
    await morning.wait('document.querySelectorAll("#archive-list .archive-row").length === 1');
    const morningRows = await morning.js('Array.from(document.querySelectorAll("#archive-list .archive-row"), row => row.dataset.record)');
    assert.deepEqual(morningRows, [first.id]);
    await evening.click('[data-tab="handover"]');
    await evening.wait('document.querySelectorAll("#archive-list .archive-row").length === 1');
    const eveningRows = await evening.js('Array.from(document.querySelectorAll("#archive-list .archive-row"), row => row.dataset.record)');
    assert.deepEqual(eveningRows, [second.id]);

    const review = await session.page();
    const link = await morning.js('document.querySelector("#archive-list .archive-row a").href');
    await review.go(link);
    await review.wait('document.querySelector("#review-output")?.dataset.recordId');
    assert.equal(await review.js('document.querySelector("#review-output").dataset.recordId'), first.id);
    assert.equal(await review.text('#review-output h2'), first.title);

    const latest = await session.page();
    await latest.go(await morning.js('document.querySelector("#review-latest").href'));
    await latest.wait('document.querySelector("#review-output")?.dataset.recordId');
    assert.equal(await latest.js('document.querySelector("#review-output").dataset.recordId'), first.id);
    await session.close();
  } finally {
    await browser?.close();
    await server.close();
  }
});

test('an unregistered legacy handover file still opens and its paper marks the source as pending', { timeout: 35000 }, async () => {
  const legacy = {
    version: 1, id: 'legacy-1', title: '旧交接乙', edition: 'morning', imprint: '晨刊初校',
    time: [1000, 2000], condition: { edition: 'morning', measure: 'wide', profile: 'quick', viewport: [650, 500] },
    events: [{ kind: 'pageshow' }],
    proof: { area: 1, frames: 2, edition: 'morning', sentence: 'mark', section: 'sounding',
      text: '旧样张句子', viewport: [650, 500], measure: 'wide', geometry: [0, 90, 500, 55], notes: [] },
    costs: { entries: [], bytes: 0 }, journey: null, checks: {},
  };
  const server = await startServer({ port: 0 });
  let browser;
  try {
    browser = await launch();
    const session = await browser.context();
    const page = await session.page();
    await page.go(server.origin + '/review');
    await page.wait('document.querySelector("#review-import")');
    await page.js('new Promise(resolve => setTimeout(resolve, 250))');
    await page.send('DOM.enable');
    const { root } = await page.send('DOM.getDocument', { depth: -1 });
    const { nodeId } = await page.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#review-file' });
    await page.send('DOM.setFileInputFiles', { nodeId, files: [legacyFile] });
    await page.click('#review-import button[type="submit"]');
    await page.wait('document.querySelector("#review-output")?.dataset.recordId');
    assert.equal(await page.text('#review-output h2'), '旧交接乙');
    assert.match(await page.text('#review-output'), /来源待核/);
    const paper = await page.js(`(async () => {
      const p = await import('/evidence/paper.mjs');
      return p.proofHtml(${JSON.stringify(legacy)});
    })()`);
    assert.match(paper, /来源读页：未登记 · 来源待核/);
    assert.match(paper, /交接编号 legacy-1/);
    await session.close();
  } finally {
    await browser?.close();
    await server.close();
  }
});
