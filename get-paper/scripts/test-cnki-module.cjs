'use strict';
// Exercise both userscripts at document-start without a browser or network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

for (const file of ['ecnu-literature-quick-access.user.js', 'ecnu-literature-quick-access-auto.user.js']) {
  function run(host, pathname) {
    const listeners = {};
    const appended = [];
    const document = {
      addEventListener(type, fn, capture) { listeners[type] = { fn, capture }; },
      createElement() { return {}; },
      head: { appendChild(node) { appended.push(node); } },
    };
    const location = { hostname: host, pathname, href: `https://${host}${pathname}` };
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
      location, document, URL, window: { location }, navigator: { language: 'en' },
      GM_getValue(_key, fallback) { return fallback; },
      GM_registerMenuCommand() {},
    }, { filename: file });
    return { listeners, appended };
  }
  const page = run('www-cnki-net-443.proxy.ecnu.edu.cn', '/');
  assert.equal(page.listeners.error.capture, true);
  const event = (src, type = 'module') => ({ target: { tagName: 'SCRIPT', type, src } });
  const path = '/kdn/index/kns8s/nvsmscripts/min/requestapi.min.js?v=123';
  page.listeners.error.fn(event('https://evil.example' + path));
  page.listeners.error.fn(event('https://piccache-cnki-net-443.proxy.ecnu.edu.cn' + path, 'text/javascript'));
  assert.equal(page.appended.length, 0);
  page.listeners.error.fn(event('https://piccache-cnki-net-443.proxy.ecnu.edu.cn' + path));
  assert.equal(page.appended.length, 1);
  assert.equal(page.appended[0].src, 'https://piccache-cnki-net-443.proxy.ecnu.edu.cn' + path);
  assert.equal(page.appended[0].type, 'module');
  assert.equal(page.appended[0].crossOrigin, 'use-credentials');
  page.listeners.error.fn(event('https://piccache-cnki-net-443.proxy.ecnu.edu.cn' + path));
  assert.equal(page.appended.length, 1, 'failed retries must not loop');
  assert.equal(run('www-cnki-net-443.proxy.ecnu.edu.cn', '/old/').listeners.error, undefined);
  assert.equal(run('kns-cnki-net-443.proxy.ecnu.edu.cn', '/').listeners.error, undefined);
  console.log(`CNKI module recovery passed: ${file}`);
}
