const origin = 'https://jcst.ict.ac.cn';
const doiPattern = /^10\.1007\/s11390-\d{3}-\d+-[a-z0-9]$/i;

export function jcstDoi(input) {
  if (doiPattern.test(input)) return input.toLowerCase();
  try {
    const url = new URL(input);
    const doi = url.origin === 'https://doi.org' ? url.pathname.slice(1)
      : url.origin === origin ? url.pathname.match(/^\/(?:[ce]n\/article\/doi|EN|CN)\/(.+?)\/?$/i)?.[1] : '';
    return doiPattern.test(doi) ? doi.toLowerCase() : '';
  } catch {
    return '';
  }
}

async function request(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response;
}

async function articleMetadata(doi) {
  const url = `${origin}/en/article/doi/${doi}`;
  try {
    const response = await request(url);
    if (new URL(response.url).origin !== origin) return null;
    const html = await response.text();
    const encoded = html.match(/\barticle_meta_data\s*=\s*["']([A-Za-z0-9+/=]+)["']/)?.[1];
    const meta = encoded && JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
    return meta?.doi?.toLowerCase() === doi ? meta : null;
  } catch {
    return null;
  }
}

async function issuePdfUrls(doi, meta) {
  let year = String(meta?.year || '');
  let issue = String(meta?.issue || '');
  if (!year || !issue) {
    const response = await request(`https://api.crossref.org/works/${encodeURIComponent(doi)}`);
    const work = (await response.json()).message;
    if (work?.DOI?.toLowerCase() !== doi) return null;
    year = String(work['published-print']?.['date-parts']?.[0]?.[0] || work.published?.['date-parts']?.[0]?.[0] || '');
    issue = String(work.issue || '');
  }
  if (!/^\d{4}$/.test(year) || !/^\d{1,2}$/.test(issue)) return null;
  const response = await request(origin + '/data/tplData', {
    method: 'POST',
    body: new URLSearchParams({ dataModel: 'article', current: '', year, issue, max: '999' }),
  });
  const data = (await response.json()).data;
  const records = data?.pagerFilter?.records;
  if (String(data?.catalog?.year) !== year || String(data.catalog.issue) !== issue || !Array.isArray(records)) return null;
  const position = records.findIndex(record => record.doi?.toLowerCase() === doi) + 1;
  if (!position) return null;
  const record = records[position - 1];
  const official = declaredPdf(record);
  if (official) return [official];
  const articleNumber = doi.split('-')[2];
  return [`${origin}/fileup/1000-9000/PDF/${year}-${issue}-${position}-${articleNumber}.pdf`];
}

function declaredPdf(article) {
  if (article?.pdfAccess !== true) return null;
  const { pdfLink, pdfFileName } = article.articleBusiness || {};
  const file = typeof pdfFileName === 'string' && /^[a-z0-9._-]+\.pdf$/i.test(pdfFileName)
    && /^\/fileJCST\/journal\/article\/jcst\/\d{4}\/\d{1,2}\/$/.test(article.filePath)
    ? article.filePath + pdfFileName : '';
  try {
    const link = new URL(pdfLink || file, origin);
    if (link.origin === origin && !link.username && !link.password && /\.pdf$/i.test(link.pathname)) return link.href;
  } catch {
    return null;
  }
  return null;
}

export async function* jcstPdfUrls(doi) {
  const meta = await articleMetadata(doi);
  const direct = declaredPdf(meta);
  if (direct) yield direct;
  const issueUrls = await issuePdfUrls(doi, meta).catch(() => null);
  for (const url of issueUrls || []) {
    if (url !== direct) yield url;
  }
  yield `${origin}/en/article/pdf/preview/${doi}`;
}

export function matchesJcstArticle(text, doi) {
  const identifiers = text.match(/(?:10\.1007\/|\bCSTR:\s*32374\.14\.)s11390-\d{3}-\d+-[a-z0-9]\b/gi) || [];
  return identifiers.some(id => id.toLowerCase().endsWith(doi.slice('10.1007/'.length)));
}
