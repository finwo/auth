import m from 'mithril';
import { describeUserAgent, formatTime, scopeLabel } from '@util/format';
import { Modal } from './modal';
import { TablePager } from './table-pager';

const PAGE_SIZE = 5;
const SEARCH_DEBOUNCE_MS = 300;

export interface UserSessionRecord {
  public_id: string;
  user: {
    id: string;
    username: string;
    display_name: string;
    home_realm_id: string | null;
    status: string;
  };
  scope: {
    type: string;
    host: string | null;
    client_id: string | null;
  };
  created_at: number;
  last_seen_at: number;
  expires_at: number;
  user_agent: string | null;
  ip: string | null;
  revoked_at: number | null;
  revoked_by: string | null;
  can_terminate: boolean;
}

export interface UserSessionsListResponse {
  sessions: UserSessionRecord[];
  page: { limit: number; offset: number; total: number };
}

export interface UserSessionsTerminateAllResponse {
  ok: boolean;
  destroyed: number;
}

export type UserSessionsRequest = (path: string, init?: RequestInit) => Promise<unknown>;

export interface UserSessionsAttrs {
  apiPrefix: string;
  sessionApiPrefix: string;
  userName: string;
  request: UserSessionsRequest;
  onAuthExpired: () => void;
}

function sessionDetailRows(session: UserSessionRecord) {
  return [
    ['Device', describeUserAgent(session.user_agent)],
    ['User agent', session.user_agent || 'Unknown'],
    ['Scope', scopeLabel(session.scope.type)],
    ['Host', session.scope.host || 'Canonical'],
    ['Client', session.scope.client_id || 'None'],
    ['IP address', session.ip || 'Unknown'],
    ['Signed in', formatTime(session.created_at)],
    ['Last seen', formatTime(session.last_seen_at)],
    ['Expires', formatTime(session.expires_at)],
  ];
}

export const UserSessions: m.Component<UserSessionsAttrs> = {
  attrs: null as UserSessionsAttrs | null,
  loadedKey: null as string | null,
  requestSeq: 0,
  search: '',
  appliedQuery: '',
  offset: 0,
  sessions: null as UserSessionRecord[] | null,
  page: null as UserSessionsListResponse['page'] | null,
  loading: false,
  error: null as Error | null,
  notice: null as string | null,
  detail: null as UserSessionRecord | null,
  terminateAllConfirm: false,
  signOutTarget: null as UserSessionRecord | null,
  pending: false,
  debounceTimer: 0 as ReturnType<typeof setTimeout> | 0,

  oninit(this: any, vnode: m.Vnode<UserSessionsAttrs>) {
    this.attrs = vnode.attrs;
    this.ensure();
  },

  onupdate(this: any, vnode: m.Vnode<UserSessionsAttrs>) {
    this.attrs = vnode.attrs;
    this.ensure();
  },

  onremove(this: any) {
    if (this.debounceTimer) clearTimeout(this.debounceTimer as ReturnType<typeof setTimeout>);
  },

  ensure(this: any) {
    const key = this.attrs.apiPrefix;
    if (key === this.loadedKey) return;
    this.loadedKey = key;
    this.requestSeq += 1;
    this.search = '';
    this.appliedQuery = '';
    this.offset = 0;
    this.sessions = null;
    this.page = null;
    this.error = null;
    this.notice = null;
    this.detail = null;
    this.terminateAllConfirm = false;
    this.signOutTarget = null;
    this.pending = false;
    this.load();
  },

  async load(this: any) {
    const { apiPrefix, request, onAuthExpired } = this.attrs;
    const seq = (this.requestSeq += 1);
    this.loading = true;
    this.error = null;
    m.redraw();

    try {
      const query = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(this.offset) });
      if (this.appliedQuery) query.set('q', this.appliedQuery);
      const response = (await request(`${apiPrefix}/sessions?${query}`)) as UserSessionsListResponse;
      if (seq !== this.requestSeq) return;
      this.sessions = response.sessions;
      this.page = response.page;
    } catch (e: any) {
      if (seq !== this.requestSeq) return;
      if (e?.status === 401) {
        onAuthExpired();
        return;
      }
      this.error = e as Error;
    } finally {
      if (seq === this.requestSeq) this.loading = false;
      m.redraw();
    }
  },

  applySearch(this: any, term: string) {
    if (this.debounceTimer) clearTimeout(this.debounceTimer as ReturnType<typeof setTimeout>);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = 0;
      const trimmed = term.trim();
      if (trimmed === this.appliedQuery.trim()) {
        this.appliedQuery = term;
        return;
      }
      this.appliedQuery = term;
      this.offset = 0;
      this.load();
    }, SEARCH_DEBOUNCE_MS);
  },

  async submitSignOut(this: any) {
    const { apiPrefix, request, userName, onAuthExpired } = this.attrs;
    const target = this.signOutTarget;
    if (!target || this.pending) return;

    this.pending = true;
    this.error = null;
    this.notice = null;

    try {
      const session = encodeURIComponent(target.public_id);
      await request(`${this.attrs.sessionApiPrefix}/${session}`, { method: 'DELETE' });
      this.signOutTarget = null;
      this.notice = `Signed ${userName} out of this session.`;
      await this.load();
    } catch (e: any) {
      if (e?.status === 401) {
        onAuthExpired();
        return;
      }
      this.error = e as Error;
    } finally {
      this.pending = false;
      m.redraw();
    }
  },

  async submitTerminateAll(this: any) {
    const { apiPrefix, request, userName, onAuthExpired } = this.attrs;
    if (this.pending) return;

    this.pending = true;
    this.error = null;
    this.notice = null;

    try {
      const response = (await request(`${apiPrefix}/sessions`, {
        method: 'DELETE',
      })) as UserSessionsTerminateAllResponse;
      this.terminateAllConfirm = false;
      this.notice = `Signed ${userName} out of ${response.destroyed} sessions across all hosts.`;
      this.offset = 0;
      await this.load();
    } catch (e: any) {
      if (e?.status === 401) {
        onAuthExpired();
        return;
      }
      this.error = e as Error;
    } finally {
      this.pending = false;
      m.redraw();
    }
  },

  view(this: any) {
    const rows = this.sessions as UserSessionRecord[] | null;
    const displayName = this.attrs.userName;

    return (
      <>
        {this.error ? (
          <div class="alert" role="alert">
            <p>{this.error.message}</p>
            <button class="button button-secondary" type="button" onclick={() => this.load()}>
              Try again
            </button>
          </div>
        ) : null}

        {this.notice ? (
          <div class="notice" role="status">
            {this.notice}
          </div>
        ) : null}

        {!rows ? (
          <div class="panel" aria-busy="true">
            <div class="skeleton skeleton-title"></div>
            <div class="skeleton"></div>
            <div class="skeleton skeleton-short"></div>
          </div>
        ) : (
          <section class="card" aria-labelledby="user-sessions-title">
            <h2 id="user-sessions-title" class="sr-only">Sessions</h2>
            <div class="toolbar toolbar-panel">
              <div class="toolbar-search">
                <input
                  type="search"
                  aria-label="Search sessions"
                  placeholder="Search sessions"
                  value={this.search}
                  oninput={(event: Event) => {
                    this.search = (event.target as HTMLInputElement).value;
                    this.applySearch(this.search);
                  }}
                />
              </div>
              <div class="toolbar-actions">
                <button
                  class="button button-danger"
                  type="button"
                  disabled={this.pending}
                  onclick={() => {
                    this.terminateAllConfirm = true;
                    m.redraw();
                  }}
                >
                  Terminate all sessions
                </button>
              </div>
            </div>
            <table class="table table-linkable">
              <thead>
                <tr>
                  <th scope="col">Device</th>
                  <th scope="col">Last seen</th>
                  <th scope="col">Expires</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((session: UserSessionRecord) => (
                  <tr
                    onclick={() => {
                      this.detail = session;
                      m.redraw();
                    }}
                  >
                    <td>
                      <span class="table-title">{describeUserAgent(session.user_agent)}</span>
                      <span class="table-sub">{session.scope.host || 'Canonical'}</span>
                    </td>
                    <td data-label="Last seen">{formatTime(session.last_seen_at)}</td>
                    <td data-label="Expires">{formatTime(session.expires_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length === 0 ? (
              <div class="empty">
                <p>{this.appliedQuery ? 'No sessions match this search.' : 'No active sessions.'}</p>
              </div>
            ) : null}
            {this.page ? (
              <TablePager
                page={this.page}
                onOffset={(offset: number) => {
                  this.offset = offset;
                  this.load();
                }}
              />
            ) : null}
          </section>
        )}

        {this.detail ? (
          <Modal title="Session details" onClose={() => {
            this.detail = null;
            m.redraw();
          }}>
            <dl class="details">
              {sessionDetailRows(this.detail).map(([label, value]) => (
                <div>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            {this.detail.can_terminate ? (
              <>
                <p class="modal-note">
                  Signing out removes this session from its host group. Other sessions are
                  unaffected.
                </p>
                <div class="modal-actions">
                  <button
                    class="button button-secondary"
                    type="button"
                    onclick={() => {
                      this.detail = null;
                      m.redraw();
                    }}
                  >
                    Close
                  </button>
                  <button
                    class="button button-danger"
                    type="button"
                    onclick={() => {
                      this.signOutTarget = this.detail;
                      this.detail = null;
                      m.redraw();
                    }}
                  >
                    Sign out this session
                  </button>
                </div>
              </>
            ) : (
              <div class="modal-actions">
                <button
                  class="button button-secondary"
                  type="button"
                  onclick={() => {
                    this.detail = null;
                    m.redraw();
                  }}
                >
                  Close
                </button>
              </div>
            )}
          </Modal>
        ) : null}

        {this.signOutTarget ? (
          <Modal title="Sign out this session" onClose={() => {
            this.signOutTarget = null;
            m.redraw();
          }}>
            <p class="modal-note">
              Sign {displayName} out of this session? Other sessions are unaffected.
            </p>
            <div class="modal-actions">
              <button
                class="button button-secondary"
                type="button"
                disabled={this.pending}
                onclick={() => {
                  this.signOutTarget = null;
                  m.redraw();
                }}
              >
                Cancel
              </button>
              <button
                class="button button-danger"
                type="button"
                disabled={this.pending}
                onclick={() => this.submitSignOut()}
              >
                {this.pending ? 'Signing out' : 'Sign out this session'}
              </button>
            </div>
          </Modal>
        ) : null}

        {this.terminateAllConfirm ? (
          <Modal title="Terminate all sessions" onClose={() => {
            this.terminateAllConfirm = false;
            m.redraw();
          }}>
            <p class="modal-note">
              This signs {displayName} out of every active session on all hosts. They can sign in
              again afterwards.
            </p>
            <div class="modal-actions">
              <button
                class="button button-secondary"
                type="button"
                disabled={this.pending}
                onclick={() => {
                  this.terminateAllConfirm = false;
                  m.redraw();
                }}
              >
                Cancel
              </button>
              <button
                class="button button-danger"
                type="button"
                disabled={this.pending}
                onclick={() => this.submitTerminateAll()}
              >
                {this.pending ? 'Terminating' : 'Terminate sessions'}
              </button>
            </div>
          </Modal>
        ) : null}
      </>
    );
  },
};
