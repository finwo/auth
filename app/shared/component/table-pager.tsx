import m from 'mithril';

export interface PagerPage {
  limit: number;
  offset: number;
  total: number;
}

export interface TablePagerAttrs {
  page: PagerPage;
  onOffset: (offset: number) => void;
}

export const TablePager: m.Component<TablePagerAttrs> = {
  view({ attrs }) {
    const { limit, offset, total } = attrs.page;
    if (total <= limit) return null;
    const start = offset + 1;
    const end = Math.min(Math.max(offset, 0) + limit, total);
    return (
      <div class="table-pager">
        <span class="table-pager-count" aria-live="polite">
          {total ? `Showing ${start}-${end} of ${total}` : 'Showing 0 of 0'}
        </span>
        <div class="table-pager-nav">
          <button
            class="button button-secondary"
            type="button"
            disabled={offset <= 0}
            onclick={() => attrs.onOffset(Math.max(0, offset - limit))}
          >
            Previous
          </button>
          <button
            class="button button-secondary"
            type="button"
            disabled={end >= total}
            onclick={() => attrs.onOffset(offset + limit)}
          >
            Next
          </button>
        </div>
      </div>
    );
  },
};
