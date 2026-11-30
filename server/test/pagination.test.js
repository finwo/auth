import test from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeLikeTerm,
  pagedResult,
  parsePagination,
  searchClause,
} from '../src/lib/pagination.js';

function expectHttpError(fn, status, code) {
  try {
    fn();
  } catch (error) {
    assert.equal(error.status, status);
    assert.equal(error.code, code);
    return;
  }
  assert.fail('Expected an HTTP error');
}

test('parsePagination applies defaults and parses integer parameters', () => {
  assert.deepEqual(parsePagination({}), { limit: 25, offset: 0, q: null });
  assert.deepEqual(parsePagination({ limit: '10', offset: '30' }), {
    limit: 10,
    offset: 30,
    q: null,
  });
  assert.deepEqual(parsePagination({ limit: 3, offset: 7 }), {
    limit: 3,
    offset: 7,
    q: null,
  });
});

test('parsePagination clamps limits above the maximum', () => {
  assert.equal(parsePagination({ limit: '100' }).limit, 100);
  assert.equal(parsePagination({ limit: '101' }).limit, 100);
  assert.equal(parsePagination({ limit: '10000' }).limit, 100);
});

test('parsePagination rejects invalid limits', () => {
  for (const limit of ['0', '-5', '1.5', '', 'abc', 'NaN', 'Infinity']) {
    expectHttpError(() => parsePagination({ limit }), 400, 'invalid_request');
  }
});

test('parsePagination rejects invalid offsets', () => {
  for (const offset of ['-1', '1.5', 'abc', 'NaN']) {
    expectHttpError(() => parsePagination({ offset }), 400, 'invalid_request');
  }
});

test('parsePagination trims and bounds the search term', () => {
  assert.equal(parsePagination({ q: '  hello  ' }).q, 'hello');
  assert.equal(parsePagination({ q: '   ' }).q, null);
  assert.equal(parsePagination({ q: 'x'.repeat(128) }).q.length, 128);
  expectHttpError(() => parsePagination({ q: 'x'.repeat(129) }), 400, 'invalid_request');
});

test('pagedResult builds the rows and page envelope', () => {
  assert.deepEqual(
    pagedResult('sessions', [{ id: 'a' }], { limit: 25, offset: 50, total: 41 }),
    {
      sessions: [{ id: 'a' }],
      page: { limit: 25, offset: 50, total: 41 },
    }
  );
});

test('escapeLikeTerm escapes backslash, percent and underscore', () => {
  assert.equal(escapeLikeTerm('a\\b%c_d'), 'a\\\\b\\%c\\_d');
  assert.equal(escapeLikeTerm('plain'), 'plain');
});

test('searchClause OR-matches whitelisted columns with an escaped term', () => {
  const { clause, params } = searchClause('100%_a\\b', ['s.user_agent', 's.ip']);
  assert.equal(
    clause,
    "(s.user_agent LIKE {search} ESCAPE '\\' OR s.ip LIKE {search} ESCAPE '\\')"
  );
  assert.deepEqual(params, { search: '%100\\%\\_a\\\\b%' });
});

test('searchClause accepts a custom parameter name and single columns', () => {
  const { clause, params } = searchClause('x', ['s.client_id'], 'filter');
  assert.equal(clause, "(s.client_id LIKE {filter} ESCAPE '\\')");
  assert.deepEqual(params, { filter: '%x%' });
});

test('searchClause rejects identifiers that are not qualified column names', () => {
  assert.throws(() => searchClause('x', ['s.ip; DROP TABLE users']));
  assert.throws(() => searchClause('x', ['1 = 1']));
  assert.throws(() => searchClause('x', []));
});
