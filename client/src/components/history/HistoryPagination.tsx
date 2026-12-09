import { ChevronLeft, ChevronRight } from 'lucide-react';

interface HistoryPaginationProps {
  page: number;
  totalPages: number;
  totalRecords: number;
  limit?: number;
  onPageChange: (page: number) => void;
  onLimitChange?: (limit: number) => void;
}

export function HistoryPagination({ page, totalPages, totalRecords, limit = 10, onPageChange }: HistoryPaginationProps) {
  if (totalPages <= 1) return null;

  const pages = Array.from({ length: totalPages }, (_, index) => index + 1);

  return (
    <nav className="history-pagination" aria-label="History pagination">
      <p>Page <strong>{page}</strong> of <strong>{totalPages}</strong> · {totalRecords} records</p>
      <div className="history-pagination-controls">
        <button
          id="btn-prev-page"
          type="button"
          className="history-page-button is-icon"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          aria-label="Previous page"
        >
          <ChevronLeft size={16} />
        </button>
        {pages.map((currentPage) => (
          <button
            type="button"
            key={currentPage}
            id={'btn-page-' + currentPage}
            className={'history-page-button ' + (currentPage === page ? 'is-active' : '')}
            aria-current={currentPage === page ? 'page' : undefined}
            onClick={() => onPageChange(currentPage)}
          >
            {currentPage}
          </button>
        ))}
        <button
          id="btn-next-page"
          type="button"
          className="history-page-button is-icon"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          aria-label="Next page"
        >
          <ChevronRight size={16} />
        </button>
      </div>
      <span className="history-pagination-limit">{limit} per page</span>
    </nav>
  );
}
