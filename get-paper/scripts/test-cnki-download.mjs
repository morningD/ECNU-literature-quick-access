#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateArticleUrl, outputName, filterSession, chooseFormat, fillCnkiIdp, confirmCnkiConsent, launchCnkiBrowser } from './cnki-download.mjs';

const article = 'https://kns.cnki.net/kcms2/article/abstract?v=example%2Fid#part';
let launches = [];
let installs = 0;
const chromium = { executablePath: () => '/missing/chromium', async launch(options) {
  launches.push(options.channel || 'chromium');
  if (options.channel) throw new Error("Chromium distribution 'chrome' is not found");
  return 'browser';
} };
const browserOptions = { fileExists: () => false, install: async () => { installs++; }, logger: () => {} };
assert.equal(await launchCnkiBrowser(chromium, browserOptions), 'browser');
assert.deepEqual(launches, ['chrome', 'chromium']);
assert.equal(installs, 1);
launches = [];
assert.equal(await launchCnkiBrowser(chromium, { ...browserOptions, fileExists: () => true }), 'browser');
assert.deepEqual(launches, ['chromium']);
assert.equal(await launchCnkiBrowser({ ...chromium, async launch(options) { return options.channel; } }, browserOptions), 'chrome');
assert.equal(installs, 1, 'installed Chrome does not trigger a download');
const blocked = { ...chromium, async launch() { throw new Error('No display available'); } };
await assert.rejects(launchCnkiBrowser(blocked, browserOptions), /No display/);
assert.equal(installs, 1, 'display failures must not trigger browser installation');
await assert.rejects(launchCnkiBrowser(chromium, { ...browserOptions, install: async () => { throw new Error('network unavailable'); } }), /network unavailable/);
assert.equal(validateArticleUrl(article), article);
for (const bad of ['https://evil.test/kcms2/article/abstract?v=x', 'http://kns.cnki.net/kcms2/article/abstract', 'https://kns.cnki.net:444/kcms2/article/abstract', 'https://kns.cnki.net.evil.test/kcms2/article/abstract', 'https://u@kns.cnki.net/kcms2/article/abstract', 'https://kns.cnki.net/other']) {
  assert.throws(() => validateArticleUrl(bad));
}
assert.match(outputName('/tmp/paper.pdf', 'caj'), /paper\.caj$/);
assert.match(outputName('/tmp/paper', 'pdf'), /paper\.pdf$/);
const state = filterSession({cookies:[{domain:'.cnki.net',name:'x'}, {domain:'idp.ecnu.edu.cn',name:'y'}, {domain:'evil.test',name:'z'}, {domain:'cnki.net.evil.test',name:'x'}], origins:[{origin:'https://kns.cnki.net',localStorage:[]}, {origin:'https://evil.test',localStorage:[]}]});
assert.equal(state.cookies.length, 2);
assert.equal(state.origins.length, 1);
function pageWith(pdfVisible, pdfExists, cajVisible) {
  return { getByRole(_role, {name}) {
    const pdf = name.test('PDF下载');
    return {first() { return this; }, async isVisible() { return pdf ? pdfVisible : cajVisible; }, async count() { return pdf ? pdfExists : Number(cajVisible); }};
  }};
}
assert.equal((await chooseFormat(pageWith(true, 1, true))).format, 'pdf');
assert.equal((await chooseFormat(pageWith(false, 0, true), {settleMs: 0})).format, 'caj');
let checks = 0;
const delayed = { getByRole(_role, {name}) {
  const pdf = name.test('PDF下载');
  return { first() { return this; }, async isVisible() { if (pdf) return ++checks >= 2; return true; }, async count() { return 0; } };
} };
assert.equal((await chooseFormat(delayed, {settleMs: 700, timeoutMs: 1500})).format, 'pdf', 'wait for a delayed PDF before falling back to CAJ');
await assert.rejects(chooseFormat(pageWith(false, 1, true), {timeoutMs: 1}), /不能推断/);
await assert.rejects(chooseFormat(pageWith(false, 0, false), {timeoutMs: 1}), /未明确提供/);
const creds = {username:'example',password:'synthetic'};
let evaluations = 0;
const badPage = {url:()=> 'https://evil.example/idp/profile/SAML2/Redirect/SSO', evaluate:()=> {evaluations++;}};
assert.equal(await fillCnkiIdp(badPage, creds), false);
assert.equal(evaluations, 0, 'never send credentials to other hosts');
const actions = [];
const page = {url:()=> 'https://idp.ecnu.edu.cn/idp/profile/SAML2/Redirect/SSO?test=1', evaluate:async()=>true, locator:s=>({async fill(v){actions.push([s,v]);},async click(){actions.push([s]);}})};
assert.equal(await fillCnkiIdp(page, creds), true);
assert.equal(actions.length, 3);
function consentPage(fields, service = 'https://fsso.cnki.net/shibboleth') {
  const events = [];
  const p = {
    url: () => 'https://idp.ecnu.edu.cn/idp/profile/SAML2/Redirect/SSO?test=1',
    async evaluate(fn) {
      const old = globalThis.document;
      globalThis.document = { body: { innerText: service }, querySelectorAll: () =>
        fields.map(label => ({querySelectorAll: () => [{textContent: label}, {textContent: '[private]'}]})) };
      try { return fn(); } finally { globalThis.document = old; }
    },
    getByRole(role) { return { async isVisible() { return true; }, async check() { events.push('limited'); }, async click() { events.push('accept'); } }; },
  };
  return {p, events};
}
let consent = consentPage(['Scoped affiliation']);
assert.equal(await confirmCnkiConsent(consent.p), true);
assert.deepEqual(consent.events, ['limited', 'accept']);
consent = consentPage(['Scoped affiliation', 'Email']);
assert.equal(await confirmCnkiConsent(consent.p), false);
assert.deepEqual(consent.events, []);
consent = consentPage(['Scoped affiliation'], 'https://example.invalid');
assert.equal(await confirmCnkiConsent(consent.p), false);
assert.deepEqual(consent.events, []);
if (process.platform !== 'win32') {
  const dir = mkdtempSync(join(tmpdir(), 'get-paper-cnki-test-'));
  try {
    const stub = join(dir, 'playwright');
    mkdirSync(stub);
    writeFileSync(join(stub, 'package.json'), JSON.stringify({name:'playwright',main:'index.js'}));
    writeFileSync(join(stub, 'index.js'), 'module.exports = {chromium:{}}');
    writeFileSync(join(stub, 'cli.js'), 'require("fs").writeFileSync(process.env.MARKER, process.argv.slice(2).join(" "))');
    const loader = join(dirname(fileURLToPath(import.meta.url)), 'lib/ensure-playwright.mjs');
    const marker = join(dir, 'installed');
    execFileSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(pathToFileURL(loader).href)}); m.installChromium();`], {
      env: { ...process.env, PLAYWRIGHT_MODULE: stub, MARKER: marker },
    });
    assert.equal(readFileSync(marker, 'utf8'), 'install chromium');
    const fakeNode = join(dir, 'node');
    writeFileSync(fakeNode, '#!/bin/sh\nprintf "%s\\n" "$1" "$2" "$3"\n');
    chmodSync(fakeNode, 0o700);
    const wrapper = join(dirname(fileURLToPath(import.meta.url)), 'fetch-paper.sh');
    const out = execFileSync('bash', [wrapper, article, join(dir, 'paper.pdf')], {
      encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
    });
    assert.match(out, /cnki-download\.mjs/);
    assert.match(out, /kns\.cnki\.net\/kcms2\/article\/abstract/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
console.log('CNKI independent download unit tests passed');
