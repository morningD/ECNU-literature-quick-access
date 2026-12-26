import assert from 'node:assert/strict';
import { jcstDoi, matchesJcstArticle } from './lib/jcst.mjs';

const doi = '10.1007/s11390-026-5979-1';
assert.equal(jcstDoi(`https://jcst.ict.ac.cn/cn/article/doi/${doi}`), doi);
assert.equal(jcstDoi(doi), doi);
assert.equal(jcstDoi(`https://example.org/cn/article/doi/${doi}`), '');
assert.ok(matchesJcstArticle(`DOI: ${doi}`, doi));
assert.ok(matchesJcstArticle('DOI: 10.1007/s11390-026-59791, CSTR: 32374.14.s11390-026-5979-1', doi));
assert.ok(!matchesJcstArticle('DOI: 10.1007/s11390-026-59791', doi));
assert.ok(!matchesJcstArticle('CSTR: 32374.14.s11390-026-5979-2', doi));
console.log('JCST routing and identifier tests passed');
