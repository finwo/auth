import m from 'mithril';
import { PageHeader } from '@component/page-header';
import { TablePager } from '@component/table-pager';
import { Breadcrumb } from '../component/breadcrumb';
import { RealmSelector } from '../component/realm-selector';
import type { AdminPageQuery, AdminRealm, AdminSession, Page } from '../util/api';
import {
  loadAdminSessionsPage,
  revokeAdminSessionRealm,
  terminateAdminSession,
} from '../util/auth';
import { formatTime, scopeLabel } from '@util/format';

interface SessionsAttrs {
  realmSlug: string | null;
  realms: AdminRealm[] | null;
  realmsError: Error | null;
  onAuthExpired: () => void;
}

type SessionAction = 'realm' | 'terminate';

const PAGE_SIZE = 25;
const SEARCH_DEBOUNCE_MS = 300;

function actionKey(action: SessionAction, session: AdminSession) {
  return `${action}:${session.public_id}`;
}

export const SessionsPage: m.Component<SessionsAttrs> = {
  attrs: null as SessionsAttrs | null,
  loadedRealm: null as string | null,
  loading: false,
  redirecting: false,
  sessions: null as AdminSession[] | null,
  search: '',
  appliedQuery: '',
  offset: 0,
  page: null as Page | null,
  requestSeq: 0,
  debounceTimer: 0 as ReturnType<typeof setTimeout> | 0,
  error: null as Error | null,
  notice: null as string | null,
  confirmKey: null as string | null,
  pendingKey: null as string | null,

  oninit(this: any, vnode: m.Vnode<SessionsAttrs>) {
    this.attrs = vnode.attrs;
    this.ensure();
  },

  onupdate(this: any, vnode: m.Vnode<SessionsAttrs>) {
    this.attrs = vnode.attrs;
    this.ensure();
  },

  onremove(this: any) {
    if (this.debounceTimer) clearTimeout(this.debounceTimer as ReturnType<typeof setTimeout>);
  },

  ensure(this: any) {
    const { realms, realmSlug } = this.attrs;
    if (!realms) return;

    if (realms.length === 0) {
      this.sessions = [];
      this.loading = false;
      this.error = null;
      if (!this.redirecting) {
        this.redirecting = true;
        m.route.set('/realms', null, { replace: true });
      }
      return;
    }

    const selected = realmSlug && realms.some((realm) => realm.slug === realmSlug);
    if (!selected) {
      if (!this.redirecting) {
        this.redirecting = true;
        m.route.set(`/sessions/${encodeURIComponent(realms[0].slug)}`, null, {
          replace: true,
        });
      }
      return;
    }

    this.redirecting = false;
    if (this.loadedRealm !== realmSlug) {
      this.notice = null;
      this.confirmKey = null;
      this.pendingKey = null;
      this.search = '';
      this.appliedQuery = '';
      this.offset = 0;
      this.sessions = null;
      this.page = null;
      this.load(realmSlug);
    }
  },

  async load(this: any, realmSlug: string) {
    this.loadedRealm = realmSlug;
    const seq = (this.requestSeq += 1);
    this.loading = true;
    this.error = null;
    m.redraw();

    try {
      const query: AdminPageQuery = { limit: PAGE_SIZE, offset: this.offset };
      if (this.appliedQuery) query.q = this.appliedQuery;
      const result = await loadAdminSessionsPage(realmSlug, query);
      if (seq !== this.requestSeq || this.loadedRealm !== realmSlug) return;
      this.sessions = result.items;
      this.page = result.page;
    } catch (e: any) {
      if (seq !== this.requestSeq || this.loadedRealm !== realmSlug) return;
      if (e?.status === 401) {
        this.attrs.onAuthExpired();
        return;
      }
      this.error = e as Error;
    } finally {
      if (seq === this.requestSeq && this.loadedRealm === realmSlug) this.loading = false;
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
      this.load(this.attrs.realmSlug);
    }, SEARCH_DEBOUNCE_MS);
  },

  async act(this: any, session: AdminSession, action: SessionAction) {
    const { realmSlug } = this.attrs;
    if (!realmSlug) return;

    const key = actionKey(action, session);
    this.pendingKey = key;
    this.error = null;
    this.notice = null;

    try {
      if (action === 'realm') {
        await revokeAdminSessionRealm(realmSlug, session.public_id);
        this.notice =
          'Realm access revoked. The next authorization for this realm requires re-verification.';
      } else {
        await terminateAdminSession(realmSlug, session.public_id);
        this.notice = 'Session terminated.';
      }
      this.confirmKey = null;
      await this.load(realmSlug);
    } catch (e: any) {
      if (e?.status === 401 || e?.status === 400) {
        this.attrs.onAuthExpired();
        return;
      }
      this.error = e as Error;
    } finally {
      this.pendingKey = null;
      m.redraw();
    }
  },

  view(this: any) {
    const { realms, realmsError } = this.attrs;
    const selected =
      realms?.find((realm) => realm.slug === this.attrs.realmSlug) || realms?.[0] || null;

    return (
      <div>
        <Breadcrumb items={[{ label: 'Sessions' }]} />
        <PageHeader
          row
          title="Sessions"
          subtitle="Active sessions with access to this realm."
        >
          <RealmSelector
            realms={realms}
            selected={selected}
            onchange={(slug: string) => {
              this.notice = null;
              m.route.set(`/sessions/${encodeURIComponent(slug)}`);
            }}
          />
        </PageHeader>

        {realmsError ? (
          <div class="alert" role="alert">
            {realmsError.message}
          </div>
        ) : null}

        {this.error ? (
          <div class="alert" role="alert">
            <p>{this.error.message}</p>
            {this.attrs.realmSlug ? (
              <button
                class="button button-secondary"
                type="button"
                onclick={() => this.load(this.attrs.realmSlug)}
              >
                Try again
              </button>
            ) : null}
          </div>
        ) : null}

        {this.notice ? (
          <div class="notice" role="status">
            {this.notice}
          </div>
        ) : null}

        {!realms ? (
          <p class="note">Loading realms</p>
        ) : realms.length === 0 ? (
          <div class="empty">
            <p>No realms are available for this account.</p>
          </div>
        ) : this.redirecting || (this.loading && !this.sessions) ? (
          <div class="stack" aria-busy="true">
            <div class="panel">
              <div class="skeleton skeleton-title"></div>
              <div class="skeleton"></div>
              <div class="skeleton skeleton-short"></div>
            </div>
            <div class="panel">
              <div class="skeleton skeleton-title"></div>
              <div class="skeleton"></div>
              <div class="skeleton skeleton-short"></div>
            </div>
          </div>
        ) : this.sessions ? (
          <div class="stack">
            <div class="toolbar toolbar-panel">
              <div class="toolbar-search">
                <input
                  type="search"
                  value={this.search}
                  aria-label="Search sessions"
                  placeholder="Search sessions"
                  oninput={(event: Event) => {
                    this.search = (event.target as HTMLInputElement).value;
                    this.applySearch(this.search);
                  }}
                />
              </div>
            </div>
            {this.sessions.map((session: AdminSession) => {
              const realmKey = actionKey('realm', session);
              const terminateKey = actionKey('terminate', session);
              const pending = this.pendingKey;
              const revokePending = pending === realmKey;
              const terminatePending = pending === terminateKey;

              return (
                <article class="panel stack-tight">
                  <div class="section-header">
                    <div>
                      <h2>{session.user.display_name || session.user.username}</h2>
                      <p class="note">
                        {session.user.username}
                        {session.user.status !== 'active'
                          ? ` \u00B7 ${session.user.status}`
                          : ''}
                      </p>
                    </div>
                    {session.revoked_at ? (
                      <span class="status">
                        Realm access revoked {formatTime(session.revoked_at)}
                      </span>
                    ) : null}
                  </div>

                  <dl class="details">
                    <div>
                      <dt>Scope</dt>
                      <dd>{scopeLabel(session.scope.type)}</dd>
                    </div>
                    <div>
                      <dt>Host</dt>
                      <dd>{session.scope.host || 'Canonical'}</dd>
                    </div>
                    <div>
                      <dt>Client</dt>
                      <dd>{session.scope.client_id || 'None'}</dd>
                    </div>
                    <div>
                      <dt>Last seen</dt>
                      <dd>{formatTime(session.last_seen_at)}</dd>
                    </div>
                    <div>
                      <dt>Expires</dt>
                      <dd>{formatTime(session.expires_at)}</dd>
                    </div>
                    <div>
                      <dt>Address</dt>
                      <dd>{session.ip || 'Unknown'}</dd>
                    </div>
                  </dl>

                  {session.user_agent ? (
                    <p class="note">{session.user_agent}</p>
                  ) : null}

                  <div class="action-row">
                    {session.revoked_at ? null : this.confirmKey === realmKey ? (
                      <div class="action-row">
                        <span class="note">Revoke this realm's access?</span>
                        <button
                          class="button button-primary"
                          type="button"
                          disabled={Boolean(pending)}
                          onclick={() => this.act(session, 'realm')}
                        >
                          {revokePending ? 'Revoking' : 'Confirm'}
                        </button>
                        <button
                          class="button button-secondary"
                          type="button"
                          disabled={Boolean(pending)}
                          onclick={() => {
                            this.confirmKey = null;
                            m.redraw();
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        class="button button-secondary"
                        type="button"
                        disabled={Boolean(pending)}
                        onclick={() => {
                          this.confirmKey = realmKey;
                          m.redraw();
                        }}
                      >
                        Revoke realm access
                      </button>
                    )}

                    {session.can_terminate ? (
                      this.confirmKey === terminateKey ? (
                        <div class="action-row">
                          <span class="note">Terminate this session?</span>
                          <button
                            class="button button-danger"
                            type="button"
                            disabled={Boolean(pending)}
                            onclick={() => this.act(session, 'terminate')}
                          >
                            {terminatePending ? 'Terminating' : 'Confirm'}
                          </button>
                          <button
                            class="button button-secondary"
                            type="button"
                            disabled={Boolean(pending)}
                            onclick={() => {
                              this.confirmKey = null;
                              m.redraw();
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          class="button button-danger"
                          type="button"
                          disabled={Boolean(pending)}
                          onclick={() => {
                            this.confirmKey = terminateKey;
                            m.redraw();
                          }}
                        >
                          Terminate session
                        </button>
                      )
                    ) : null}
                  </div>
                </article>
              );
            })}
            {this.sessions.length === 0 ? (
              <div class="empty">
                <p>
                  {this.appliedQuery
                    ? 'No sessions match this search.'
                    : 'No active sessions with access to this realm.'}
                </p>
              </div>
            ) : null}
            {this.page ? (
              <TablePager
                page={this.page}
                onOffset={(offset: number) => {
                  this.offset = offset;
                  this.load(this.attrs.realmSlug);
                }}
              />
            ) : null}
          </div>
        ) : (
          <div class="empty">
            <p>No active sessions with access to this realm.</p>
          </div>
        )}
      </div>
    );
  },
};
