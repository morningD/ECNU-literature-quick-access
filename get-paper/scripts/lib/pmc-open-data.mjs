const bucket = 'https://pmc-oa-opendata.s3.amazonaws.com';
const converter = 'https://pmc.ncbi.nlm.nih.gov/tools/idconv/api/v1/articles/';

function articleId(input) {
  if (/^PMC\d+(?:\.\d+)?$/i.test(input)) return input.toUpperCase();
  try {
    const url = new URL(input);
    if (url.origin !== 'https://pmc.ncbi.nlm.nih.gov') return '';
    return url.pathname.match(/^\/articles\/(PMC\d+(?:\.\d+)?)(?:\/|$)/i)?.[1].toUpperCase() || '';
  } catch {
    return '';
  }
}

export async function resolvePmc(input, { request = fetch } = {}) {
  let id = articleId(input);
  if (!id) {
    const doi = input.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
    if (!/^10\.\d+\/\S+$/i.test(doi)) return null;
    const query = new URLSearchParams({ ids: doi, idtype: 'doi', format: 'json', tool: 'get-paper' });
    if (process.env.GET_PAPER_NCBI_EMAIL) query.set('email', process.env.GET_PAPER_NCBI_EMAIL);
    const response = await request(converter + '?' + query, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`PMC DOI 查询返回 HTTP ${response.status}`);
    const data = await response.json();
    const match = data.records?.find(record => record.doi?.toLowerCase() === doi.toLowerCase());
    id = match?.pmcid || '';
    if (!/^PMC\d+$/.test(id)) return null;
  }

  const [pmcid, requestedVersion] = id.split('.');
  const prefix = requestedVersion ? `${id}/` : `${pmcid}.`;
  const query = new URLSearchParams({ 'list-type': '2', prefix });
  const response = await request(bucket + '/?' + query, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`PMC 开放数据查询返回 HTTP ${response.status}`);
  const listing = await response.text();
  if (!/<ListBucketResult[\s>]/.test(listing) || /<IsTruncated>true<\/IsTruncated>/.test(listing)) {
    throw new Error('PMC 开放数据返回了无法确认完整性的文件列表');
  }
  const pattern = new RegExp(`^(${pmcid}\\.([0-9]+))/\\1\\.pdf$`);
  const candidates = [];
  for (const [, key] of listing.matchAll(/<Key>([^<]+)<\/Key>/g)) {
    const match = key.match(pattern);
    if (match && (!requestedVersion || match[2] === requestedVersion)) {
      candidates.push({ key, version: Number(match[2]) });
    }
  }
  candidates.sort((a, b) => b.version - a.version);
  return { pmcid, pmcPdf: candidates.length ? `${bucket}/${candidates[0].key}` : '' };
}
