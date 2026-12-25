'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

for (const file of ['ecnu-literature-quick-access.user.js', 'ecnu-literature-quick-access-auto.user.js']) {
  const source = fs.readFileSync(file, 'utf8');
  function run(url, options = {}) {
    const state = options.state || {};
    const tasks = [];
    const events = {};
    const navigation = [];
    let now = options.now || 1000000;
    let status = options.status || 'unknown';
    let submitted = 0;
    const original = new URL(url);
    const location = { hostname: original.hostname, pathname: original.pathname, href: original.href,
      assign(v) { navigation.push(v); }, replace(v) { navigation.push(v); }, reload() { navigation.push('reload'); } };
    const login = { textContent: '机构登录', getClientRects: () => status === 'out' ? [1] : [] };
    const name = { get textContent() { return status === 'in' ? '华东师范大学' : ''; }, getClientRects: () => status === 'in' ? [1] : [] };
    const captchaParent = { opacity: options.captcha === 'hidden-parent' ? '0' : '1', getClientRects: () => [1] };
    const captcha = { parentElement: captchaParent, getClientRects: () => [1] };
    const container = { querySelector(sel) { return sel === '.ecp_header_unitName' ? name : sel === '#ecpHideUnit' ? login : null; } };
    const button = { disabled: false, classList: { remove() {} }, click() { submitted++; } };
    const form = { action: options.action || 'https://idp.ecnu.edu.cn/idp/profile/SAML2/Redirect/SSO?execution=x', querySelector() { return button; } };
    const user = { form, dispatchEvent() {} };
    const pass = { form, dispatchEvent() {} };
    const document = { readyState: 'complete', documentElement: {}, body: {},
      addEventListener(type, fn) { events[type] = fn; },
      querySelectorAll() { return options.schoolLink ? [{textContent:'华东师范大学',href:'https://fsso.cnki.net/Shibboleth.sso/Login?entityID=https%3A%2F%2Fidp.ecnu.edu.cn%2Fidp%2Fshibboleth&target=https%3A%2F%2Ffsso.cnki.net%2Fsecure%2Fdefault.aspx'}] : []; },
      querySelector(sel) {
        if (sel === '#tCaptchaDyMainWrap') return options.captcha ? captcha : null;
        if (sel === '.ecp_header_login_status') return status === 'unknown' ? null : container;
        if (sel === 'img[alt="https://fsso.cnki.net/shibboleth"], img[src="https://fsso.cnki.net/shibboleth"]') return options.service === false ? null : {};
        if (sel === 'input#username[name="j_username"]') return user;
        if (sel === 'input#password[name="j_password"][type="password"]') return pass;
        return null;
      }
    };
    const win = { location, getComputedStyle(e) { return { display: e.getClientRects().length ? 'block' : 'none', visibility: 'visible', opacity: e.opacity || '1' }; } };
    win.top = win.self = win;
    function Input() {}
    Object.defineProperty(Input.prototype, 'value', { set(value) { this.val = value; } });
    win.HTMLInputElement = Input;
    class FakeDate extends Date { static now() { return now; } }
    const ctx = { location, document, window: win, URL, Date: FakeDate, HTMLInputElement: Input,
      Event: class {}, MutationObserver: class { observe() {} disconnect() {} },
      setTimeout(fn, delay) { tasks.push({ at: now + delay, fn }); },
      GM_getValue(key, fallback) { if (key === 'credentials') return options.noCredentials ? null : JSON.stringify({u:'Ow==',p:'OQ=='}); return fallback; },
      GM_notification() {}, GM_setValue() {}, GM_getTab(cb) { cb(state); }, GM_saveTab(tab, cb) { if (cb) cb(); }, GM_registerMenuCommand() {},
      atob(v) { return Buffer.from(v, 'base64').toString('binary'); }, btoa(v) { return Buffer.from(v, 'binary').toString('base64'); }
    };
    vm.runInNewContext(source, ctx, { filename: file });
    function advance(ms) { const end = now + ms; while (true) { tasks.sort((a,b)=>a.at-b.at); if (!tasks.length || tasks[0].at > end) break; const task = tasks.shift(); now = task.at; task.fn(); } now = end; }
    return { state, navigation, events, advance, setStatus(v) { status = v; }, get submitted() { return submitted; } };
  }
  const target = 'https://kns.cnki.net/kns8s/AdvSearch?q=test#section';
  let p = run(target, { status: 'in' }); p.advance(20000); assert.equal(p.navigation.length, 0);
  p = run(target, { status: 'unknown' }); p.advance(20000); assert.equal(p.navigation.length, 0);
  p = run(target, { status: 'out' }); p.advance(6000); p.setStatus('in'); p.advance(15000); assert.equal(p.navigation.length, 0, 'delayed login must not trigger renewal');
  p = run(target, { status: 'out' }); p.events.keydown(); p.advance(20000); assert.equal(p.navigation.length, 0, 'typing must not be interrupted');
  p = run(target, { status: 'out', captcha: 'visible' }); p.advance(20000); assert.equal(p.navigation.length, 0, 'visible CAPTCHA must stop renewal');
  p = run(target, { status: 'out', captcha: 'hidden-parent' }); p.advance(11000); assert.equal(p.navigation.length, 1, 'transparent parent hides CAPTCHA');
  p = run(target, { status: 'out' }); p.advance(11000); assert.match(p.navigation[0], /^https:\/\/fsso\.cnki\.net\/Shibboleth\.sso\/Login\?/); assert.equal(p.state.cnkiFlow.target, target);
  const flow = p.state;
  let fsso = run('https://fsso.cnki.net/', {state: {cnkiFlow: {...flow.cnkiFlow}}, schoolLink: true, now: 1012000}); assert.match(fsso.navigation[0], /Shibboleth/);
  fsso = run('https://fsso.cnki.net/', {state: fsso.state, schoolLink: true, now: 1013000}); assert.deepEqual(fsso.navigation, [target]);
  fsso = run('https://fsso.cnki.net/', {state: fsso.state, now: 1014000}); assert.equal(fsso.navigation.length, 0, 'FSSO return must not loop');
  fsso = run('https://fsso.cnki.net/', {state: {cnkiFlow: {...flow.cnkiFlow, target: 'https://evil.example/'}}, now: 1012000}); assert.equal(fsso.navigation.length, 0, 'never return to untrusted sites');
  let failed = run('https://www.cnki.net/', { state: {cnkiFlow: {...flow.cnkiFlow}}, status: 'out', now: 1013000 }); failed.advance(11000); assert.deepEqual(failed.navigation, ['reload']);
  let retry = run('https://www.cnki.net/', { state: failed.state, status: 'out', now: 1025000 }); retry.advance(11000); assert.deepEqual(retry.navigation, [target]); assert.equal(retry.state.cnkiFlow.started, undefined);
  let idp = run('https://idp.ecnu.edu.cn/idp/profile/SAML2/Redirect/SSO?execution=x', { state: flow, now: 1011000, service: false }); idp.advance(1000); assert.equal(idp.submitted, 0);
  idp = run('https://idp.ecnu.edu.cn/idp/profile/SAML2/Redirect/SSO?execution=x', { state: flow, now: 1011000, action: 'https://evil.example/' }); idp.advance(1000); assert.equal(idp.submitted, 0);
  idp = run('https://idp.ecnu.edu.cn/idp/profile/SAML2/Redirect/SSO?execution=x', { state: {}, now: 1011000 }); idp.advance(1000); assert.equal(idp.submitted, 0, 'other tabs must not receive credentials');
  idp = run('https://idp.ecnu.edu.cn/idp/profile/SAML2/Redirect/SSO?execution=x', { state: flow, now: 1500000 }); idp.advance(1000); assert.equal(idp.submitted, 0, 'expired flows must not submit credentials');
  idp = run('https://idp.ecnu.edu.cn/idp/profile/SAML2/Redirect/SSO?execution=x', { state: flow, now: 1011000 }); idp.advance(1000); assert.equal(idp.submitted, 1);
  idp = run('https://idp.ecnu.edu.cn/idp/profile/SAML2/Redirect/SSO?execution=x', { state: flow, now: 1012000 }); idp.advance(1000); assert.equal(idp.submitted, 0, 'never resubmit failed credentials');
  let landing = run('https://www.cnki.net/', { state: flow, status: 'in', now: 1013000 }); landing.advance(6000); assert.deepEqual(landing.navigation, [target]);
  p = run(target, { state: flow, status: 'out', now: 1020000 }); p.advance(20000); assert.equal(p.navigation.length, 0, 'cooldown prevents loops');
  p.advance(900000); assert.equal(p.navigation.length, 0, 'cooldown expiry alone does not schedule a retry');
  p = run(target, { state: flow, status: 'out', now: 1920000 }); p.advance(11000); assert.equal(p.navigation.length, 1, 'reloading after cooldown starts a new attempt');
  p = run(target, { state: {}, status: 'out', now: 1020000 }); p.advance(11000); assert.equal(p.navigation.length, 1, 'cooldown does not carry over to a new tab');
  p = run('https://fsso.cnki.net/', { status: 'out' }); p.advance(20000); assert.equal(p.navigation.length, 0, 'FSSO must not enter WebVPN');
  p = run('https://fsso.cnki.net/', { state: {}, status: 'out' }); p.advance(20000); assert.equal(p.navigation.length, 0);
  console.log(`CNKI institutional login passed: ${file}`);
}
