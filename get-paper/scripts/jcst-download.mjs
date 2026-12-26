import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { jcstDoi, jcstPdfUrls, matchesJcstArticle } from './lib/jcst.mjs';

const run = promisify(execFile);
const [input, output] = process.argv.slice(2);
const doi = jcstDoi(input);
if (!doi || !output) {
  console.error('用法：jcst-download.mjs <JCST 文章 URL 或 DOI> <输出 PDF>');
  process.exit(2);
}

const destination = resolve(output);
await mkdir(dirname(destination), { recursive: true });
const work = await mkdtemp(join(dirname(destination), '.get-paper-jcst-'));
const file = join(work, 'article.pdf');
try {
  const fetchPaper = fileURLToPath(new URL('./fetch-paper.sh', import.meta.url));
  const failures = [];
  let saved = false;
  for await (const url of jcstPdfUrls(doi)) {
    try {
      await run('bash', [fetchPaper, url, file, '--cookie-jar', join(work, 'cookies.txt')]);
      const { stdout } = await run('pdftotext', ['-f', '1', '-l', '3', file, '-'], { timeout: 30000 });
      if (!matchesJcstArticle(stdout, doi)) throw new Error('PDF 前三页没有匹配的 DOI 或 CSTR');
    } catch (error) {
      failures.push(error.stderr?.trim() || error.message);
      continue;
    }
    await rename(file, destination);
    console.log(`✓ ${destination}（JCST PDF，文章 ${doi}）`);
    console.log(`来源：${url}`);
    saved = true;
    break;
  }
  if (!saved) throw new Error(failures.join('\n'));
} catch (error) {
  console.error(`JCST 原站下载失败：${error.stderr?.trim() || error.message}`);
  process.exitCode = 1;
} finally {
  await rm(work, { recursive: true, force: true });
}
