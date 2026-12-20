// Kept in its own file (no imports) so server components — the category page
// reads its first page of products on the server — can use the same number as
// the browser without pulling the HTTP client and the stores into the server.

/** Rows per page for product listings (the API allows at most 100). */
export const PRODUCTS_PAGE_SIZE = 48
