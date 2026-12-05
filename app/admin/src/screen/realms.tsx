import m from 'mithril';
import { Modal } from '@component/modal';
import { PageHeader } from '@component/page-header';
import { TablePager } from '@component/table-pager';
import {
  brandingFromInput,
  brandingValidationErrorField,
  logoUrlError,
  normalizePreviewColor,
  validateBrandingFields,
} from '@util/branding';
import { Breadcrumb } from '../component/breadcrumb';
import {
  createAdminRealm,
  deleteAdminRealm,
  loadAdminRealmsPage,
} from '../util/auth';
import {
  appUrl,
  type AdminPageQuery,
  type AdminRealm,
  type Page,
} from '../util/api';

interface RealmsAttrs {
  realms: AdminRealm[] | null;
  realmsError: Error | null;
  canCreateRealm: boolean;
  onAuthExpired: () => void;
  onRealmsChanged: () => Promise<void>;
}

interface RealmCreateValue {
  display_name: string;
  slug: string;
  logo_url: string;
  primary_color: string;
}

type RealmCreateField = 'display_name' | 'slug' | 'logo_url' | 'primary_color';

interface RealmCreateValidation {
  message: string;
  field: RealmCreateField;
}

const RESERVED_SLUGS = new Set(['admin', 'account', 'global']);
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const PAGE_SIZE = 25;
const SEARCH_DEBOUNCE_MS = 300;

function defaultCreateValue(): RealmCreateValue {
  return {
    display_name: '',
    slug: '',
    logo_url: '',
    primary_color: '',
  };
}

function slugify(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
}

function ownerName(realm: AdminRealm) {
  return realm.owner?.display_name || realm.owner?.username || 'Unassigned';
}

function ownerMeta(realm: AdminRealm) {
  return realm.owner?.email || realm.owner?.username || 'No owner assigned';
}

function validateCreate(
  value: RealmCreateValue,
  existingSlugs: Set<string>
): RealmCreateValidation | null {
  const displayName = value.display_name.trim();
  const slug = value.slug.trim().toLowerCase();

  if (!displayName) {
    return { message: 'Display name is required.', field: 'display_name' };
  }
  if (/[\r\n]/.test(value.display_name)) {
    return { message: 'Display name must be a single line.', field: 'display_name' };
  }
  if (displayName.length > 100) {
    return { message: 'Display name must be 100 characters or fewer.', field: 'display_name' };
  }
  if (!slug) {
    return { message: 'Realm ID is required.', field: 'slug' };
  }
  if (!SLUG_PATTERN.test(slug)) {
    return {
      message: 'Realm ID must use lowercase letters, numbers and hyphens.',
      field: 'slug',
    };
  }
  if (slug.length > 63) {
    return { message: 'Realm ID must be 63 characters or fewer.', field: 'slug' };
  }
  if (RESERVED_SLUGS.has(slug)) {
    return { message: `Realm ID ${slug} is reserved.`, field: 'slug' };
  }
  if (existingSlugs.has(slug)) {
    return { message: 'Realm ID already exists.', field: 'slug' };
  }

  return validateBrandingFields(value);
}

function createFieldFromError(message: string | null | undefined): RealmCreateField | null {
  if (!message) return null;
  if (/realm slug|realm id/i.test(message)) return 'slug';
  if (/display_name|display name/i.test(message)) return 'display_name';
  return brandingValidationErrorField(message);
}

export const RealmsPage: m.Component<RealmsAttrs> = {
  attrs: null as RealmsAttrs | null,
  search: '',
  appliedQuery: '',
  offset: 0,
  rows: null as AdminRealm[] | null,
  page: null as Page | null,
  requestSeq: 0,
  debounceTimer: 0 as ReturnType<typeof setTimeout> | 0,
  loadError: null as Error | null,
  notice: null as string | null,
  createOpen: false,
  createValue: defaultCreateValue(),
  createError: null as Error | string | null,
  createInvalidField: null as RealmCreateField | null,
  slugTouched: false,
  creating: false,
  deleteTarget: null as AdminRealm | null,
  deleteConfirm: '',
  deleteError: null as Error | null,
  deleting: false,

  oninit(this: any, vnode: m.Vnode<RealmsAttrs>) {
    this.attrs = vnode.attrs;
    this.load();
  },

  onupdate(this: any, vnode: m.Vnode<RealmsAttrs>) {
    this.attrs = vnode.attrs;
  },

  onremove(this: any) {
    if (this.debounceTimer) clearTimeout(this.debounceTimer as ReturnType<typeof setTimeout>);
  },

  async load(this: any) {
    const seq = (this.requestSeq += 1);
    this.loadError = null;
    m.redraw();

    try {
      const query: AdminPageQuery = { limit: PAGE_SIZE, offset: this.offset };
      if (this.appliedQuery) query.q = this.appliedQuery;
      const result = await loadAdminRealmsPage(query);
      if (seq !== this.requestSeq) return;
      this.rows = result.items;
      this.page = result.page;
    } catch (e: any) {
      if (seq !== this.requestSeq) return;
      if (e?.status === 401) {
        this.attrs.onAuthExpired();
        return;
      }
      this.loadError = e as Error;
    } finally {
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

  resetCreate(this: any) {
    this.createOpen = false;
    this.createValue = defaultCreateValue();
    this.createError = null;
    this.createInvalidField = null;
    this.slugTouched = false;
    this.creating = false;
  },

  resetDelete(this: any) {
    this.deleteTarget = null;
    this.deleteConfirm = '';
    this.deleteError = null;
    this.deleting = false;
  },

  existingSlugs(this: any) {
    return new Set((this.attrs?.realms || []).map((realm: AdminRealm) => realm.slug));
  },

  openCreate(this: any) {
    this.resetCreate();
    this.createOpen = true;
    m.redraw();
  },

  openDelete(this: any, realm: AdminRealm) {
    this.resetDelete();
    this.deleteTarget = realm;
    m.redraw();
  },

  async submitCreate(this: any) {
    const validationError = validateCreate(this.createValue, this.existingSlugs());
    if (validationError) {
      this.createError = validationError.message;
      this.createInvalidField = validationError.field;
      m.redraw();
      return;
    }

    this.creating = true;
    this.createError = null;
    this.createInvalidField = null;
    m.redraw();

    try {
      const response = await createAdminRealm({
        slug: this.createValue.slug.trim().toLowerCase(),
        display_name: this.createValue.display_name.trim(),
        ...brandingFromInput(this.createValue),
      });
      await this.attrs.onRealmsChanged();
      await this.load();
      this.notice = `Realm ${response.realm.display_name} created.`;
      this.resetCreate();
    } catch (e: any) {
      if (e?.status === 401 || (e?.status === 400 && e?.code !== 'invalid_request')) {
        this.attrs.onAuthExpired();
        return;
      }
      this.createError = e as Error;
      this.createInvalidField =
        e?.code === 'realm_slug_exists' ? 'slug' : createFieldFromError(e?.message);
    } finally {
      this.creating = false;
      m.redraw();
    }
  },

  async submitDelete(this: any) {
    const realm = this.deleteTarget;
    if (!realm || this.deleteConfirm.trim() !== realm.slug || this.deleting) return;

    this.deleting = true;
    this.deleteError = null;
    m.redraw();

    try {
      await deleteAdminRealm(realm.slug);
      await this.attrs.onRealmsChanged();
      await this.load();
      this.notice = `Realm ${realm.display_name} deleted.`;
      this.resetDelete();
    } catch (e: any) {
      if (e?.status === 401 || e?.status === 400) {
        this.attrs.onAuthExpired();
        return;
      }
      this.deleteError = e as Error;
    } finally {
      this.deleting = false;
      m.redraw();
    }
  },

  view(this: any) {
    const { realmsError, canCreateRealm } = this.attrs;
    const rows = this.rows;
    const settingsPath = (realm: AdminRealm) =>
      `/settings/${encodeURIComponent(realm.slug)}`;
    const hostsPath = (realm: AdminRealm) => `/hosts/${encodeURIComponent(realm.slug)}`;
    const domainsPath = (realm: AdminRealm) =>
      `/email-domains/${encodeURIComponent(realm.slug)}`;
    const previewLogo = logoUrlError(this.createValue.logo_url)
      ? ''
      : this.createValue.logo_url.trim();
    const previewColor = normalizePreviewColor(this.createValue.primary_color);
    const deleteSlug = this.deleteTarget?.slug || '';
    const deleteConfirmationMatches =
      Boolean(this.deleteTarget) && this.deleteConfirm.trim() === deleteSlug;

    return (
      <div>
        <Breadcrumb items={[{ label: 'Realms' }]} />
        <PageHeader title="Realms" subtitle="Realm registry and administrative access." />

        {realmsError ? (
          <div class="alert" role="alert">
            <p>{realmsError.message}</p>
            <button
              class="button button-secondary"
              type="button"
              onclick={() => this.attrs.onRealmsChanged()}
            >
              Try again
            </button>
          </div>
        ) : null}

        {this.loadError ? (
          <div class="alert" role="alert">
            <p>{this.loadError.message}</p>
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
            <div class="skeleton"></div>
            <div class="skeleton skeleton-short"></div>
          </div>
        ) : (
          <section class="card" aria-label="Realm registry">
            <div class="toolbar toolbar-panel">
              <div class="toolbar-search">
                <input
                  type="search"
                  value={this.search}
                  aria-label="Search realms"
                  placeholder="Search realms"
                  oninput={(event: Event) => {
                    this.search = (event.target as HTMLInputElement).value;
                    this.applySearch(this.search);
                  }}
                />
              </div>
              <div class="toolbar-actions">
                {canCreateRealm ? (
                  <button class="button button-primary" type="button" onclick={() => this.openCreate()}>
                    Register realm
                  </button>
                ) : null}
              </div>
            </div>

            <table class="table table-linkable">
              <thead>
                <tr>
                  <th scope="col">Realm</th>
                  <th scope="col">Owner</th>
                  <th scope="col">Members</th>
                  <th scope="col">Hosts</th>
                  <th scope="col">Domains</th>
                  <th scope="col">Clients</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((realm: AdminRealm) => {
                  const href = settingsPath(realm);
                  return (
                    <tr
                      tabindex="0"
                      role="link"
                      onclick={() => m.route.set(href)}
                      onkeydown={(event: KeyboardEvent) => {
                        if (event.target !== event.currentTarget) return;
                        if (event.key !== 'Enter' && event.key !== ' ') return;
                        event.preventDefault();
                        m.route.set(href);
                      }}
                    >
                      <td data-label="Realm">
                        <a
                          class="table-title link"
                          href={appUrl(href)}
                          onclick={(event: MouseEvent) => {
                            event.preventDefault();
                            event.stopPropagation();
                            m.route.set(href);
                          }}
                        >
                          {realm.display_name}
                        </a>
                        <span class="table-sub">{realm.slug}</span>
                      </td>
                      <td data-label="Owner">
                        <span class="table-title">{ownerName(realm)}</span>
                        <span class="table-sub">{ownerMeta(realm)}</span>
                      </td>
                      <td data-label="Members" class="u-nowrap">{realm.member_count}</td>
                      <td data-label="Hosts" class="u-nowrap">
                        {realm.can_edit ? (
                          <a
                            class="link"
                            href={appUrl(hostsPath(realm))}
                            onclick={(event: MouseEvent) => {
                              event.preventDefault();
                              event.stopPropagation();
                              m.route.set(hostsPath(realm));
                            }}
                          >
                            {realm.host_count}
                          </a>
                        ) : (
                          realm.host_count
                        )}
                      </td>
                      <td data-label="Domains" class="u-nowrap">
                        {realm.can_edit ? (
                          <a
                            class="link"
                            href={appUrl(domainsPath(realm))}
                            onclick={(event: MouseEvent) => {
                              event.preventDefault();
                              event.stopPropagation();
                              m.route.set(domainsPath(realm));
                            }}
                          >
                            {realm.email_domain_count}
                          </a>
                        ) : (
                          realm.email_domain_count
                        )}
                      </td>
                      <td data-label="Clients" class="u-nowrap">{realm.client_count}</td>
                      <td data-label="Actions">
                        {realm.can_delete ? (
                          <button
                            class="button-inline button-danger"
                            type="button"
                            onclick={(event: MouseEvent) => {
                              event.stopPropagation();
                              this.openDelete(realm);
                            }}
                          >
                            Delete realm
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {rows.length === 0 ? (
              <div class="empty">
                <p>
                  {this.appliedQuery
                    ? 'No realms match this search.'
                    : 'No realms are available for this account.'}
                </p>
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

        {this.createOpen ? (
          <Modal title="Register a realm" onClose={() => this.resetCreate()}>
            <form
              onsubmit={(event: Event) => {
                event.preventDefault();
                this.submitCreate();
              }}
            >
              {this.createError ? (
                <div class="alert" role="alert">
                  {typeof this.createError === 'string'
                    ? this.createError
                    : this.createError.message}
                </div>
              ) : null}

              <div class="field">
                <span class="field-label">Display name</span>
                <input
                  class="field-control"
                  value={this.createValue.display_name}
                  maxlength="100"
                  placeholder="Acme Inc"
                  data-modal-autofocus
                  disabled={this.creating}
                  aria-invalid={this.createInvalidField === 'display_name' ? 'true' : null}
                  oninput={(event: Event) => {
                    const value = (event.target as HTMLInputElement).value;
                    this.createValue.display_name = value;
                    if (!this.slugTouched) {
                      this.createValue.slug = slugify(value);
                    }
                    this.createError = null;
                    this.createInvalidField = null;
                  }}
                />
              </div>

              <div class="field">
                <span class="field-label">Realm ID</span>
                <input
                  class="field-control"
                  value={this.createValue.slug}
                  maxlength="63"
                  placeholder="acme"
                  spellcheck="false"
                  disabled={this.creating}
                  aria-invalid={this.createInvalidField === 'slug' ? 'true' : null}
                  oninput={(event: Event) => {
                    this.createValue.slug = (event.target as HTMLInputElement).value;
                    this.slugTouched = true;
                    this.createError = null;
                    this.createInvalidField = null;
                  }}
                />
              </div>
              <p class="modal-note">
                Lowercase letters, numbers and hyphens. admin, account and global are reserved.
              </p>

              <div class="field-grid">
                <div class="field">
                  <span class="field-label">Logo URL</span>
                  <input
                    class="field-control"
                    type="url"
                    value={this.createValue.logo_url}
                    placeholder="https://app.example.test/logo.svg"
                    maxlength="2048"
                    disabled={this.creating}
                    aria-invalid={this.createInvalidField === 'logo_url' ? 'true' : null}
                    oninput={(event: Event) => {
                      this.createValue.logo_url = (event.target as HTMLInputElement).value;
                      this.createError = null;
                      this.createInvalidField = null;
                    }}
                  />
                </div>

                <div class="field">
                  <span class="field-label">Primary color</span>
                  <input
                    class="field-control"
                    value={this.createValue.primary_color}
                    placeholder="#25a"
                    maxlength="7"
                    spellcheck="false"
                    disabled={this.creating}
                    aria-invalid={this.createInvalidField === 'primary_color' ? 'true' : null}
                    oninput={(event: Event) => {
                      this.createValue.primary_color = (event.target as HTMLInputElement).value;
                      this.createError = null;
                      this.createInvalidField = null;
                    }}
                  />
                </div>
              </div>

              <div class="branding-preview" aria-hidden="true">
                <span class={`branding-logo-preview${previewLogo ? '' : ' is-empty'}`}>
                  {previewLogo ? (
                    <img
                      src={previewLogo}
                      alt=""
                      onerror={(event: Event) => {
                        (event.target as HTMLImageElement).style.visibility = 'hidden';
                      }}
                    />
                  ) : null}
                </span>
                <span
                  class={`branding-color-preview${previewColor ? '' : ' is-empty'}`}
                  style={previewColor ? { background: previewColor } : {}}
                ></span>
              </div>

              <div class="modal-actions">
                <button
                  class="button button-secondary"
                  type="button"
                  disabled={this.creating}
                  onclick={() => this.resetCreate()}
                >
                  Cancel
                </button>
                <button class="button button-primary" type="submit" disabled={this.creating}>
                  {this.creating ? 'Creating' : 'Create realm'}
                </button>
              </div>
            </form>
          </Modal>
        ) : null}

        {this.deleteTarget ? (
          <Modal title="Delete realm" onClose={() => this.resetDelete()}>
            <p class="modal-note">
              Delete {this.deleteTarget.display_name} ({deleteSlug})? Realm settings, clients,
              hosts, email domains, sessions, consents, refresh tokens and memberships will be
              permanently removed. Users remain global accounts; home-realm users return to no
              home realm.
            </p>
            {this.deleteError ? (
              <div class="alert" role="alert">
                {this.deleteError.message}
              </div>
            ) : null}

            <div class="field">
              <span class="field-label">Confirm realm ID</span>
              <input
                class="field-control"
                value={this.deleteConfirm}
                maxlength="63"
                placeholder={deleteSlug}
                autocomplete="off"
                spellcheck="false"
                data-modal-autofocus
                disabled={this.deleting}
                oninput={(event: Event) => {
                  this.deleteConfirm = (event.target as HTMLInputElement).value;
                  this.deleteError = null;
                }}
              />
            </div>
            <p class="modal-note">Type the realm ID exactly to confirm.</p>

            <div class="modal-actions">
              <button
                class="button button-secondary"
                type="button"
                disabled={this.deleting}
                onclick={() => this.resetDelete()}
              >
                Cancel
              </button>
              <button
                class="button button-danger"
                type="button"
                disabled={!deleteConfirmationMatches || this.deleting}
                onclick={() => this.submitDelete()}
              >
                {this.deleting ? 'Deleting' : 'Delete realm'}
              </button>
            </div>
          </Modal>
        ) : null}
      </div>
    );
  },
};
