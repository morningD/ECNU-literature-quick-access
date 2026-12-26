import assert from 'node:assert/strict';
import { resolvePmc } from './lib/pmc-open-data.mjs';

const doi = '10.1093/bioinformatics/btae375';
const pmcid = 'PMC11211211';
const listing = (keys) => new Response('<ListBucketResult><IsTruncated>false</IsTruncated>' +
  keys.map(key => `<Contents><Key>${key}</Key></Contents>`).join('') + '</ListBucketResult>');
const main = version => `${pmcid}.${version}/${pmcid}.${version}.pdf`;
const keys = [main(2), main(10), `${pmcid}.11/supplementary.pdf`];

const found = await resolvePmc(doi, { request: async (input) => {
  const url = new URL(input);
  if (url.hostname === 'pmc.ncbi.nlm.nih.gov') {
    assert.equal(url.searchParams.get('ids'), doi);
    return Response.json({ records: [{ doi, pmcid }] });
  }
  assert.equal(url.searchParams.get('prefix'), `${pmcid}.`);
  return listing(keys);
} });
assert.equal(found.pmcid, pmcid);
assert.ok(found.pmcPdf.endsWith('/' + main(10)));

const versioned = await resolvePmc(`https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}.2/`, {
  request: async (input) => {
    assert.equal(new URL(input).searchParams.get('prefix'), `${pmcid}.2/`);
    return listing(keys);
  },
});
assert.ok(versioned.pmcPdf.endsWith('/' + main(2)));

assert.equal((await resolvePmc(pmcid, { request: async () => listing([keys[2]]) })).pmcPdf, '');
assert.equal(await resolvePmc(doi, { request: async () => Response.json({ records: [{ doi: '10.1234/wrong', pmcid }] }) }), null);
console.log('PMC Open Data tests passed');
