#!/usr/bin/env node
/** 独立知网浏览器：校外登录、PDF 优先、CAJ 回退和人工验证码接力。 */
import { chmod, link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, extname, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';

const here = dirname(fileURLToPath(import.meta.url));
const { loadCredentials } = await import(pathToFileURL(join(here, 'iab/sso-login.mjs')).href);
const { loadPlaywright, installChromium } = await import(pathToFileURL(join(here, 'lib/ensure-playwright.mjs')).href);
const execFile = promisify(execFileCallback);
const conf = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'get-paper');
const sessionFile = join(conf, 'cnki-session.json');
const ENTRY = 'https://fsso.cnki.net/Shibboleth.sso/Login?entityID=https%3A%2F%2Fidp.ecnu.edu.cn%2Fidp%2Fshibboleth&target=https%3A%2F%2Ffsso.cnki.net%2Fsecure%2Fdefault.aspx';
const pause = ms => new Promise(r => setTimeout(r, ms));
const log = message => console.error(message);

export function validateArticleUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('文章地址不是有效 URL'); }
  if (url.origin !== 'https://kns.cnki.net' || url.username || url.password ||
      !/^\/kcms2\/article\/abstract\/?$/i.test(url.pathname)) {
    throw new Error('仅支持 https://kns.cnki.net/kcms2/article/abstract 文章页');
  }
  return url.href;
}

export function outputName(input, format) {
  const path = resolve(input);
  const ext = extname(path).toLowerCase();
  const base = ext === '.pdf' || ext === '.caj' ? path.slice(0, -ext.length) : path;
  return base + '.' + format;
}

export function filterSession(state) {
  const allowed = domain => {
    const host = String(domain || '').replace(/^\./, '').toLowerCase();
    return host === 'cnki.net' || host.endsWith('.cnki.net') || host === 'idp.ecnu.edu.cn';
  };
  return {
    cookies: (state.cookies || []).filter(cookie => allowed(cookie.domain)),
    origins: (state.origins || []).filter(item => {
      try { const u = new URL(item.origin); return u.protocol === 'https:' && allowed(u.hostname); } catch { return false; }
    }),
  };
}

async function loadSession() {
  try { return filterSession(JSON.parse(await readFile(sessionFile, 'utf8'))); }
  catch { return undefined; }
}

async function saveSession(context) {
  const state = filterSession(await context.storageState());
  await mkdir(conf, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(conf, '.cnki-session-'));
  try {
    const tmp = join(dir, 'state.json');
    await writeFile(tmp, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
    await chmod(tmp, 0o600);
    const { rename } = await import('node:fs/promises');
    await rename(tmp, sessionFile);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

async function institution(page) {
  try {
    return await page.evaluate(() => {
      const root = document.querySelector('.ecp_header_login_status');
      const name = root?.querySelector('.ecp_header_unitName');
      const visible = el => !!el && getComputedStyle(el).display !== 'none' &&
        getComputedStyle(el).visibility !== 'hidden' && el.getClientRects().length > 0;
      if (visible(name) && name.textContent.trim()) return 'in';
      const login = root?.querySelector('#ecpHideUnit');
      if (visible(login) && !name?.textContent.trim() && login.textContent.trim() === '机构登录') return 'out';
      return 'unknown';
    });
  } catch { return 'unknown'; }
}

async function waitInstitution(page, ms = 15000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await institution(page) === 'in') return true;
    await pause(1000);
  }
  return false;
}

export async function fillCnkiIdp(page, creds) {
  const url = new URL(page.url());
  if (url.origin !== 'https://idp.ecnu.edu.cn' || url.pathname !== '/idp/profile/SAML2/Redirect/SSO') return false;
  const valid = await page.evaluate(() => {
    const service = document.querySelector('img[alt="https://fsso.cnki.net/shibboleth"]');
    const user = document.querySelector('input#username[name="j_username"]');
    const pass = document.querySelector('input#password[name="j_password"][type="password"]');
    const form = user?.form;
    const button = form?.querySelector('button[name="_eventId_proceed"][type="submit"]');
    if (!service || !user || !pass || !form || pass.form !== form || !button) return false;
    const action = new URL(form.action, location.href);
    return action.origin === 'https://idp.ecnu.edu.cn' && action.pathname === location.pathname;
  }).catch(() => false);
  if (!valid) return false;
  await page.locator('input#username[name="j_username"]').fill(creds.username);
  await page.locator('input#password[name="j_password"][type="password"]').fill(creds.password);
  await page.locator('button[name="_eventId_proceed"][type="submit"]').click();
  return true;
}

export async function confirmCnkiConsent(page) {
  const url = new URL(page.url());
  if (url.origin !== 'https://idp.ecnu.edu.cn' || url.pathname !== '/idp/profile/SAML2/Redirect/SSO') return false;
  // Only the specific service and single affiliation field previously
  // approved for CNKI are eligible. Unknown attributes need human review.
  const safe = await page.evaluate(() => {
    if (!document.body?.innerText.includes('https://fsso.cnki.net/shibboleth')) return false;
    const fields = Array.from(document.querySelectorAll('table tr'))
      .map(row => Array.from(row.querySelectorAll('td, th')))
      .filter(cells => cells.length >= 2)
      .map(cells => cells[0].textContent.trim());
    return fields.length === 1 && fields[0] === 'Scoped affiliation';
  }).catch(() => false);
  if (!safe) return false;
  const limited = page.getByRole('radio', { name: '下次登录时再次提示', exact: true });
  const accept = page.getByRole('button', { name: '接受', exact: true });
  if (!await limited.isVisible().catch(() => false) || !await accept.isVisible().catch(() => false)) return false;
  await limited.check();
  await accept.click();
  return true;
}

async function login(page, articleUrl, timeoutMs) {
  log('未确认机构身份，正在通过知网校外入口登录。');
  await page.goto(ENTRY, { waitUntil: 'domcontentloaded', timeout: 60000 });
  let attempted = false;
  let credsLoaded = false;
  let creds = null;
  let prompted = false;
  let consentAlerted = false;
  let consentAttempted = false;
  let selectedAgain = false;
  let checkedReturn = false;
  let lastRoute = '';
  const end = Date.now() + timeoutMs;
  while (Date.now() < end && !page.isClosed()) {
    const current = new URL(page.url());
    const route = current.origin + current.pathname;
    if (route !== lastRoute) {
      lastRoute = route;
      if (current.origin === 'https://idp.ecnu.edu.cn' || current.origin === 'https://fsso.cnki.net') log(`认证页面：${route}`);
    }
    if (current.origin === 'https://idp.ecnu.edu.cn' && !attempted) {
      if (!credsLoaded) { credsLoaded = true; creds = loadCredentials(); }
      let submitted = false;
      try { submitted = !!creds && await fillCnkiIdp(page, creds); }
      catch { attempted = true; log('学校登录提交状态不明确，已停止自动重试；请检查浏览器。'); }
      if (submitted) {
        attempted = true;
        log('已提交学校登录；如出现信息授权或验证码，请在独立浏览器中完成。');
      } else if (!prompted) {
        log('正在等待学校认证；如页面要求授权、验证码或凭据，请在独立浏览器中完成。');
        prompted = true;
      }
    }
    if (current.origin === 'https://idp.ecnu.edu.cn' && attempted && !consentAlerted &&
        await page.getByRole('button', { name: '接受', exact: true }).isVisible().catch(() => false)) {
      if (!consentAttempted) {
        consentAttempted = true;
        try {
          if (await confirmCnkiConsent(page)) {
            log('已确认知网机构身份信息共享，仅适用于本次登录。');
            continue;
          }
        } catch { /* Do not submit the same consent twice. */ }
      }
      log('学校要求确认的信息与已知范围不同，请在独立浏览器中审阅并处理。');
      consentAlerted = true;
    }
    if (current.hostname.endsWith('.cnki.net') && current.hostname !== 'fsso.cnki.net') {
      if (await waitInstitution(page, 5000)) return;
    }
    // CNKI may return to its institution selector after a successful SAML exchange.
    if (current.origin === 'https://fsso.cnki.net' && current.pathname === '/') {
      if (!selectedAgain) {
        selectedAgain = true;
        const school = page.getByRole('link', { name: '华东师范大学', exact: true });
        const href = await school.getAttribute('href').catch(() => null);
        let link;
        try { link = new URL(href, current); } catch { link = null; }
        if (link && link.origin === 'https://fsso.cnki.net' && link.pathname === '/Shibboleth.sso/Login' &&
            link.searchParams.get('entityID') === 'https://idp.ecnu.edu.cn/idp/shibboleth' &&
            link.searchParams.get('target') === 'https://fsso.cnki.net/secure/default.aspx') {
          await page.goto(link.href, { waitUntil: 'domcontentloaded', timeout: 60000 });
          continue;
        }
      }
      if (!checkedReturn) {
        checkedReturn = true;
        await page.goto(articleUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
        if (await waitInstitution(page, 10000)) return;
      }
      if (!prompted) {
        log('尚未确认知网机构登录，请在独立浏览器完成校外登录或必要的授权。');
        prompted = true;
      }
    }
    await pause(1000);
  }
  throw new Error('未能确认知网机构登录；请检查登录状态、授权或验证码');
}

export async function chooseFormat(page, { settleMs = 4000, timeoutMs = 15000 } = {}) {
  const pdf = page.getByRole('link', { name: /^PDF下载$/i }).first();
  const caj = page.getByRole('link', { name: /^CAJ下载$/i }).first();
  const end = Date.now() + timeoutMs;
  let cajSince = null;
  do {
    if (await pdf.isVisible().catch(() => false)) return { format: 'pdf', locator: pdf };
    const pdfExists = await pdf.count();
    if (!pdfExists && await caj.isVisible().catch(() => false)) {
      if (cajSince === null) cajSince = Date.now();
      if (Date.now() - cajSince >= settleMs) return { format: 'caj', locator: caj };
    } else cajSince = null;
    await pause(250);
  } while (Date.now() < end);
  if (await pdf.count()) throw new Error('PDF 入口存在但不可用，不能推断该文没有 PDF');
  throw new Error('页面未明确提供 PDF 或 CAJ 下载入口；请检查权限或页面是否加载完成');
}

function monitorDownloads(context) {
  let finish;
  let done = false;
  const promise = new Promise(resolveDownload => { finish = d => { if (!done) { done = true; resolveDownload(d); } }; });
  const attach = page => page.on('download', finish);
  context.pages().forEach(attach);
  context.on('page', attach);
  return { promise, isDone: () => done };
}

async function visibleCaptcha(page) {
  try {
    return await page.evaluate(() => {
      const el = document.querySelector('#tCaptchaDyMainWrap, #captcha, .captcha, iframe[src*="captcha"]');
      if (!el || !el.getClientRects().length) return false;
      for (let node = el; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      }
      return true;
    });
  } catch { return false; }
}

async function downloadArticle(context, page, selection, timeoutMs) {
  const monitor = monitorDownloads(context);
  await selection.locator.click({ timeout: 30000 });
  const end = Date.now() + timeoutMs;
  let alerted = false;
  let seenCaptcha = false;
  let retried = false;
  let hiddenSince = 0;
  while (Date.now() < end && !monitor.isDone()) {
    const pages = context.pages();
    const states = await Promise.all(pages.map(visibleCaptcha));
    if (states.some(Boolean)) {
      seenCaptcha = true;
      hiddenSince = 0;
      if (!alerted) {
        log('需要人工安全验证：请在 get-paper 打开的独立浏览器完成验证码，程序会等待并继续。');
        alerted = true;
      }
    } else if (seenCaptcha && !retried) {
      if (!hiddenSince) hiddenSince = Date.now();
      if (Date.now() - hiddenSince >= 2500 && !monitor.isDone()) {
        retried = true;
        if (await selection.locator.isVisible().catch(() => false)) await selection.locator.click({ timeout: 10000 });
      }
    } else if (!alerted && Date.now() > end - timeoutMs + 15000) {
      log('等待下载：若浏览器显示登录、授权或验证码，请在该独立窗口完成。');
      alerted = true;
    }
    await pause(500);
  }
  if (!monitor.isDone()) throw new Error('等待下载超时；请检查验证码、登录状态和访问权限');
  return monitor.promise;
}

export async function launchCnkiBrowser(chromium, { install = installChromium, fileExists = existsSync, logger = log } = {}) {
  const executable = chromium.executablePath();
  if (fileExists(executable)) return chromium.launch({ headless: false });
  try { return await chromium.launch({ headless: false, channel: 'chrome' }); }
  catch (err) {
    if (!/distribution ['"]chrome['"] is not found|executable doesn't exist/i.test(String(err.message))) throw err;
  }
  await install({ log: logger });
  try { return await chromium.launch({ headless: false }); }
  catch (err) { throw new Error(`Chromium 已安装但无法启动，请检查图形环境及系统依赖：${err.message}`); }
}

export async function runDownload(article, out, { timeoutMs = 300000 } = {}) {
  article = validateArticleUrl(article);
  if (!out) throw new Error('请指定输出文件路径或不带扩展名的文件名');
  const pdf = outputName(out, 'pdf');
  const caj = outputName(out, 'caj');
  if (existsSync(pdf) || existsSync(caj)) throw new Error('目标 PDF 或 CAJ 已存在；请指定其他文件名');
  const python = process.platform === 'win32' ? 'python' : 'python3';
  try { await execFile(python, ['-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)'], { timeout: 10000 }); }
  catch { throw new Error('知网下载需要 Python 3.9 或更高版本；请先安装并确保命令可用'); }
  const { chromium } = await loadPlaywright({ log });
  const browser = await launchCnkiBrowser(chromium);
  let staging;
  try {
    staging = await mkdtemp(join(dirname(pdf), '.get-paper-cnki-'));
    const ctx = await browser.newContext({ acceptDownloads: true, storageState: await loadSession() });
    const page = await ctx.newPage();
    await page.goto(article, { waitUntil: 'domcontentloaded', timeout: 60000 });
    if (!await waitInstitution(page, 15000)) await login(page, article, timeoutMs);
    if (new URL(page.url()).origin !== 'https://kns.cnki.net' || new URL(page.url()).pathname !== new URL(article).pathname) {
      await page.goto(article, { waitUntil: 'domcontentloaded', timeout: 60000 });
      if (!await waitInstitution(page, 15000)) throw new Error('已返回文章页但机构身份未确认');
    }
    await saveSession(ctx);
    const selection = await chooseFormat(page);
    log(selection.format === 'pdf' ? '页面提供 PDF，优先下载 PDF。' : '页面未显示 PDF，尝试 CAJ。');
    if (selection.format === 'pdf') {
      try { await execFile('pdftotext', ['-v'], { timeout: 10000 }); }
      catch { throw new Error('PDF 校验需要 pdftotext（Poppler）；请安装并加入 PATH 后重试'); }
    }
    const download = await downloadArticle(ctx, page, selection, timeoutMs);
    if (await download.failure()) throw new Error('浏览器报告下载失败');
    const temporary = join(staging, 'download');
    await download.saveAs(temporary);
    const { stdout } = await execFile(python, [join(here, 'validate-cnki-file.py'), temporary], { timeout: 150000 });
    const checked = JSON.parse(stdout);
    if (checked.format !== selection.format) {
      // A CAJ-labelled response may actually contain a PDF; preserve its real type.
      if (!(selection.format === 'caj' && checked.format === 'pdf')) throw new Error('下载内容与请求格式不一致');
    }
    const destination = outputName(out, checked.format);
    await link(temporary, destination);
    return { path: destination, format: checked.format, status: checked.status, bytes: checked.bytes, verification: checked.verification };
  } finally {
    await browser.close();
    if (staging) await rm(staging, { recursive: true, force: true });
  }
}

const isCli = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const [article, out] = process.argv.slice(2);
  if (!article || !out) {
    console.error('用法：node cnki-download.mjs <知网文章页URL> <输出路径或文件名>');
    process.exitCode = 2;
  } else {
    await mkdir(dirname(resolve(out)), { recursive: true });
    try { console.log(JSON.stringify(await runDownload(article, out))); }
    catch (err) { console.error(`知网下载失败：${err.message}`); process.exitCode = 1; }
  }
}
