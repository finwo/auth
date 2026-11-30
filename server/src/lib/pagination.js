import { HttpError } from './http/http-error.js';

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
const MAX_SEARCH_LENGTH = 128;
const SEARCH_COLUMN = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)?$/;

function invalidRequest(message) {
  return new HttpError(400, 'invalid_request', message);
}

export function parsePagination(query = {}) {
  let limit = DEFAULT_LIMIT;
  if (query.limit !== undefined) {
    limit = Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1) {
      throw invalidRequest('limit must be a positive integer');
    }
    if (limit > MAX_LIMIT) limit = MAX_LIMIT;
  }

  let offset = 0;
  if (query.offset !== undefined) {
    offset = Number(query.offset);
    if (!Number.isInteger(offset) || offset < 0) {
      throw invalidRequest('offset must be a non-negative integer');
    }
  }

  let q = null;
  if (query.q !== undefined) {
    q = String(query.q).trim();
    if (q.length > MAX_SEARCH_LENGTH) {
      throw invalidRequest(`q must be at most ${MAX_SEARCH_LENGTH} characters`);
    }
    if (!q) q = null;
  }

  return { limit, offset, q };
}

export function pagedResult(resourceKey, rows, { limit, offset, total }) {
  return {
    [resourceKey]: rows,
    page: { limit, offset, total },
  };
}

export function escapeLikeTerm(term) {
  return String(term).replace(/[\\%_]/g, (char) => `\\${char}`);
}

// Column names come from caller-owned whitelists, never request input; the
// identifier guard keeps that contract enforced at runtime.
export function searchClause(term, columns, param = 'search') {
  if (!Array.isArray(columns) || columns.length === 0) {
    throw new Error('searchClause requires at least one column');
  }
  const conditions = columns.map((column) => {
    if (!SEARCH_COLUMN.test(column)) {
      throw new Error(`invalid search column: ${column}`);
    }
    return `${column} LIKE {${param}} ESCAPE '\\'`;
  });
  return {
    clause: `(${conditions.join(' OR ')})`,
    params: { [param]: `%${escapeLikeTerm(term)}%` },
  };
}
