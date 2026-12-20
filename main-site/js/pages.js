// Page arithmetic for the browse list. This file has no imports and touches no
// page elements, so the tests can load it directly in Node.

// How many pages a list of `itemCount` items needs at `pageSize` items a page.
// An empty list still has one (empty) page.
export function pageCountFor(itemCount, pageSize) {
  if (itemCount <= 0) {
    return 1;
  }
  return Math.ceil(itemCount / pageSize);
}

// Keeps a page number inside 1 .. pageCount. Anything that is not a whole
// number counts as page 1.
export function clampPage(pageNumber, pageCount) {
  if (!Number.isInteger(pageNumber) || pageNumber < 1) {
    return 1;
  }
  if (pageNumber > pageCount) {
    return pageCount;
  }
  return pageNumber;
}

// The first and last item positions (counted from 1) shown on a page, for text
// like "showing 21 to 40".
export function pageRange(pageNumber, pageSize, itemCount) {
  const firstPosition = (pageNumber - 1) * pageSize + 1;
  const lastPosition = Math.min(pageNumber * pageSize, itemCount);
  return { firstPosition, lastPosition };
}

// The page buttons to draw, as a list of page numbers with the word 'gap'
// where a run of pages is left out. The first and last pages are always shown,
// plus `neighbourCount` pages on each side of the current one. A gap that
// would hide only one page shows that page instead, because a "..." takes the
// same room as the number.
//
// Example: currentPage 6 of 18 with one neighbour gives
// [1, 'gap', 5, 6, 7, 'gap', 18].
export function pageNumbersToShow(currentPage, pageCount, neighbourCount = 1) {
  const wantedPages = new Set([1, pageCount]);
  for (let offset = -neighbourCount; offset <= neighbourCount; offset += 1) {
    const pageNumber = currentPage + offset;
    if (pageNumber >= 1 && pageNumber <= pageCount) {
      wantedPages.add(pageNumber);
    }
  }

  const sortedPages = [...wantedPages].sort((first, second) => first - second);
  const items = [];
  let previousPage = 0;
  for (const pageNumber of sortedPages) {
    const skippedCount = pageNumber - previousPage - 1;
    if (skippedCount === 1) {
      items.push(previousPage + 1);
    } else if (skippedCount > 1) {
      items.push('gap');
    }
    items.push(pageNumber);
    previousPage = pageNumber;
  }
  return items;
}
