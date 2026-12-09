(function () {
  'use strict';

  const Logic = window.BottomlessStarredLogic;
  const ShopModule = window.BottomlessShopModule;
  if (!Logic) return;

  const ORDERS_API_URL = 'https://app.bottomless.com/api/orders';
  const IN_TRANSITION_API_URL = 'https://app.bottomless.com/api/orders/in-transition';
  const PRODUCT_API_BASE = 'https://app.bottomless.com/api/products';
  const AVAILABILITY_CONCURRENCY = 4;

  const PREF_GROUP_KEY = 'btl_starred_group_repeats';
  const PREF_COLLAPSE_KEY = 'btl_starred_collapsed';
  const PREF_FLOAT_AVAIL_KEY = 'btl_starred_float_available';
  const PREF_STATS_OPEN_KEY = 'btl_orders_stats_open';
  const AVAIL_HISTORY_KEY = 'btl_starred_availability_history_v1';

  const TOOLBAR_ATTR = 'data-btl-orders-toolbar';
  const STATS_ATTR = 'data-btl-orders-stats';
  const SECTION_ATTR = 'data-btl-starred-section';
  const PRODUCT_ID_ATTR = 'data-btl-product-id';
  const ORDER_ID_ATTR = 'data-btl-order-id';
  const AVAIL_SUMMARY_ATTR = 'data-btl-avail-summary';
  const HIDDEN_ORDER_CLASS = 'btl-hidden-order';
  const HIDDEN_GROUP_CLASS = 'btl-hidden-group';

  const state = {
    lastPathname: '',
    fetchInFlight: null,
    classified: null,
    inTransitionOrders: [],
    availabilityByProductId: new Map(),
    availabilityClassifiedRef: null,
    availabilityRunId: 0,
    lastRenderSignature: '',
    groupRepeats: readBoolPref(PREF_GROUP_KEY, true),
    collapsed: readBoolPref(PREF_COLLAPSE_KEY, false),
    floatAvailableFirst: readBoolPref(PREF_FLOAT_AVAIL_KEY, true),
    statsOpen: readBoolPref(PREF_STATS_OPEN_KEY, false),
    exportMenuOpen: false,
    expandedNotes: new Set(),
    filter: {
      query: '',
      availableOnly: false,
      hasNotesOnly: false,
      dislikedOnly: false,
    },
    isApplyingDom: false,
    scheduledTimer: null,
  };

  function readBoolPref(key, fallback) {
    try {
      const val = window.localStorage.getItem(key);
      if (val === 'true') return true;
      if (val === 'false') return false;
    } catch (_) {
      // Ignore storage errors
    }
    return fallback;
  }

  function writeBoolPref(key, value) {
    try {
      window.localStorage.setItem(key, value ? 'true' : 'false');
    } catch (_) {
      // Ignore storage errors
    }
  }

  function readAvailabilityHistory() {
    try {
      const raw = window.localStorage.getItem(AVAIL_HISTORY_KEY);
      if (raw) return JSON.parse(raw);
    } catch (_) {
      // Ignore storage errors
    }
    return {};
  }

  function writeAvailabilityHistory(history) {
    try {
      window.localStorage.setItem(AVAIL_HISTORY_KEY, JSON.stringify(history));
    } catch (_) {
      // Ignore storage errors
    }
  }

  function normalizePath() {
    return window.location.pathname.replace(/\/+$/, '') || '/';
  }

  function isOrdersPage() {
    return normalizePath() === '/orders';
  }

  function isShopPage() {
    const p = normalizePath();
    return p === '/shop' || p.startsWith('/shop/');
  }

  function buildAuthHeaders() {
    let storedToken = null;
    try {
      storedToken = window.localStorage.getItem('bottomless_access_token');
    } catch (_) {
      storedToken = null;
    }
    const token = Logic.getAuthToken(storedToken, document.cookie);
    const headers = { Accept: 'application/json' };
    if (token) {
      headers.Authorization = token;
    }
    return headers;
  }

  async function fetchJson(url) {
    const res = await fetch(url, {
      method: 'GET',
      credentials: 'include',
      headers: buildAuthHeaders(),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} for ${url}`);
    }
    return res.json();
  }

  async function loadOrdersData(forceRefresh) {
    if (!forceRefresh && state.classified) {
      return state.classified;
    }
    if (state.fetchInFlight) {
      return state.fetchInFlight;
    }

    state.fetchInFlight = (async () => {
      try {
        const [ordersPayload, inTransitionPayload] = await Promise.all([
          fetchJson(ORDERS_API_URL),
          fetchJson(IN_TRANSITION_API_URL).catch(() => ({ data: [] })),
        ]);
        const orders = Array.isArray(ordersPayload && ordersPayload.data)
          ? ordersPayload.data
          : [];
        state.inTransitionOrders = Array.isArray(
          inTransitionPayload && inTransitionPayload.data
        )
          ? inTransitionPayload.data
          : [];
        state.classified = Logic.classifyOrders(orders);
        state.availabilityByProductId.clear();
        state.availabilityClassifiedRef = null;
        state.availabilityRunId += 1;
        return state.classified;
      } catch (err) {
        console.debug('[Bottomless Companion] Unable to load orders:', err);
        return null;
      } finally {
        state.fetchInFlight = null;
      }
    })();

    return state.fetchInFlight;
  }

  function findPanelSections() {
    const sections = Array.from(
      document.querySelectorAll('#panel-content section.panel-section')
    ).filter((el) => !el.hasAttribute(SECTION_ATTR));

    let inProgressSection = null;
    let historySection = null;

    for (const sec of sections) {
      const titleEl = sec.querySelector('header h5.title, h5.title');
      const titleText = titleEl ? titleEl.textContent.trim().toLowerCase() : '';
      if (titleText === 'in progress') {
        inProgressSection = sec;
      } else if (titleText === 'history') {
        historySection = sec;
      }
    }

    return { inProgressSection, historySection };
  }

  function extractCardDetailsFromDom(anchorEl) {
    if (!anchorEl) return null;
    const imgEl = anchorEl.querySelector('img');
    const vendorEl = anchorEl.querySelector('.text-uppercase.text-secondary');
    const strongEl = anchorEl.querySelector('strong');
    const dateLabelEl = anchorEl.querySelector('.text-right .extra-small');
    const dateValueEl = anchorEl.querySelector('.text-right .font-weight-bold');

    return {
      imageSrc: imgEl ? imgEl.getAttribute('src') || '' : '',
      vendorName: vendorEl ? vendorEl.textContent.trim() : '',
      name: strongEl ? strongEl.textContent.trim() : '',
      dateLabel: dateLabelEl ? dateLabelEl.textContent.trim() : '',
      dateText: dateValueEl ? dateValueEl.textContent.trim() : '',
    };
  }

  function createChevronSvg() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');

    const poly = document.createElementNS(ns, 'polyline');
    poly.setAttribute('points', '9 18 15 12 9 6');
    svg.appendChild(poly);
    return svg;
  }

  function triggerDownload(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function hasActiveOrderFilter() {
    return Boolean(
      state.filter.query.trim() ||
        state.filter.availableOnly ||
        state.filter.hasNotesOnly ||
        state.filter.dislikedOnly
    );
  }

  function closeAllMobileTooltips(exceptEl) {
    const open = document.querySelectorAll('.btl-shop-btn.is-tooltip-open');
    for (const btn of open) {
      if (btn !== exceptEl) {
        btn.classList.remove('is-tooltip-open');
      }
    }
  }

  function buildShopControl(item, availability) {
    const status = (availability && availability.status) || 'checking';
    const sizes =
      availability && Array.isArray(availability.availableSizes)
        ? availability.availableSizes
        : [];
    const shopHref = item.slug
      ? `/products/${encodeURIComponent(item.slug)}`
      : '/shop';

    if (status === 'available') {
      const a = document.createElement('a');
      a.className = 'btl-shop-btn btl-shop-btn--available';
      a.href = shopHref;
      a.title =
        sizes.length > 0
          ? `View in Shop — Available (${sizes.join(', ')})`
          : 'View in Shop — Available now';
      a.setAttribute('aria-label', `Shop ${item.name} (Available)`);
      a.addEventListener('click', (event) => {
        // Keep the link native so it navigates to /products/<slug> instead of triggering the parent card
        event.stopPropagation();
      });

      const dot = document.createElement('span');
      dot.className = 'btl-shop-dot';
      dot.setAttribute('aria-hidden', 'true');
      a.appendChild(dot);
      a.appendChild(document.createTextNode('Shop'));

      const arrow = document.createElement('span');
      arrow.className = 'btl-shop-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '→';
      a.appendChild(arrow);
      return a;
    }

    if (status === 'unavailable') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btl-shop-btn btl-shop-btn--unavailable';
      btn.setAttribute('aria-disabled', 'true');
      btn.title = 'Unavailable';
      btn.setAttribute('aria-label', `${item.name}: Unavailable`);

      btn.appendChild(document.createTextNode('Shop'));

      // Red corner icon on top right that shows "Unavailable" on hover (and tap on mobile)
      const redIcon = document.createElement('span');
      redIcon.className = 'btl-shop-unavail-icon';
      redIcon.title = 'Unavailable';
      redIcon.setAttribute('aria-hidden', 'true');
      redIcon.textContent = '!';
      btn.appendChild(redIcon);

      const tooltip = document.createElement('span');
      tooltip.className = 'btl-shop-tooltip';
      tooltip.setAttribute('role', 'tooltip');
      tooltip.textContent = 'Unavailable';
      btn.appendChild(tooltip);

      // Mobile / touch friendly: tapping toggles the "Unavailable" tooltip without opening the order card
      let hideTimer = null;
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const willOpen = !btn.classList.contains('is-tooltip-open');
        closeAllMobileTooltips(btn);
        btn.classList.toggle('is-tooltip-open', willOpen);
        if (hideTimer) window.clearTimeout(hideTimer);
        if (willOpen) {
          hideTimer = window.setTimeout(() => {
            btn.classList.remove('is-tooltip-open');
          }, 2400);
        }
      });

      return btn;
    }

    // Checking or unknown fallback
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className =
      status === 'unknown'
        ? 'btl-shop-btn btl-shop-btn--unknown'
        : 'btl-shop-btn btl-shop-btn--checking';
    btn.title =
      status === 'unknown'
        ? 'Availability could not be verified — click to open in Shop'
        : 'Checking current availability…';
    btn.textContent = status === 'unknown' ? 'Shop ?' : 'Shop…';
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (status === 'unknown' && item.slug) {
        window.location.assign(shopHref);
      }
    });
    return btn;
  }

  function applyCardAvailabilityVisuals(cardEl, item, availability) {
    if (!cardEl) return;
    const status = (availability && availability.status) || 'checking';
    const isBackInStock = Boolean(
      availability && availability.isBackInStock && status === 'available'
    );

    cardEl.classList.toggle(
      'btl-starred-card--unavailable',
      status === 'unavailable'
    );
    cardEl.classList.toggle(
      'btl-starred-card--back-in-stock',
      isBackInStock
    );

    // Replace Shop button slot
    const slot = cardEl.querySelector('[data-btl-shop-slot]');
    if (slot) {
      slot.textContent = '';
      slot.appendChild(buildShopControl(item, availability));
    }

    // Update or inject Back-in-Stock badge in the name row
    const nameRow = cardEl.querySelector('.btl-starred-name-row');
    if (nameRow) {
      let bisBadge = nameRow.querySelector('.btl-back-in-stock-badge');
      if (isBackInStock) {
        if (!bisBadge) {
          bisBadge = document.createElement('span');
          bisBadge.className = 'btl-back-in-stock-badge';
          bisBadge.textContent = 'Back in stock!';
          bisBadge.title = 'Previously unavailable — now back in stock!';
          nameRow.appendChild(bisBadge);
        }
      } else if (bisBadge) {
        bisBadge.remove();
      }
    }
  }

  function updateAvailabilitySummaryPill(summaryEl, classified) {
    if (!summaryEl || !classified) return;
    const summary = Logic.summarizeAvailability(
      classified.uniqueStarredCoffees,
      state.availabilityByProductId
    );

    if (summary.total === 0) {
      summaryEl.style.display = 'none';
      return;
    }

    summaryEl.style.display = '';
    if (summary.checking > 0) {
      const done = summary.total - summary.checking;
      summaryEl.className = 'btl-avail-summary-pill btl-avail-summary-pill--checking';
      summaryEl.textContent =
        done > 0
          ? `Checking availability (${done}/${summary.total})…`
          : 'Checking availability…';
      summaryEl.title = 'Checking live availability for your starred coffees';
    } else if (summary.available > 0) {
      summaryEl.className = 'btl-avail-summary-pill btl-avail-summary-pill--available';
      summaryEl.textContent =
        summary.backInStock > 0
          ? `${summary.available} available · ${summary.backInStock} back in stock!`
          : `${summary.available} available`;
      summaryEl.title = `${summary.available} of ${summary.total} starred ${
        summary.total === 1 ? 'coffee is' : 'coffees are'
      } currently available`;
    } else {
      summaryEl.className = 'btl-avail-summary-pill btl-avail-summary-pill--none';
      summaryEl.textContent = '0 available';
      summaryEl.title = 'None of your starred coffees are currently available';
    }
  }

  async function fetchProductAvailability(item) {
    if (item && item.slug) {
      try {
        const url = `${PRODUCT_API_BASE}/${encodeURIComponent(
          item.slug
        )}?withDraft=true&withHidden=true`;
        const res = await fetch(url, {
          method: 'GET',
          credentials: 'include',
          headers: buildAuthHeaders(),
        });

        if (res.status === 404) {
          return {
            status: 'unavailable',
            availableSizes: [],
            reason: 'not_found',
          };
        }

        if (res.ok) {
          const product = await res.json();
          return Logic.evaluateProductAvailability(
            product,
            item.fallbackVariants
          );
        }
      } catch (err) {
        console.debug(
          `[Bottomless Companion] Availability fetch failed for ${item.slug}:`,
          err
        );
      }
    }

    if (
      item &&
      Array.isArray(item.fallbackVariants) &&
      item.fallbackVariants.length > 0
    ) {
      return Logic.evaluateProductAvailability({
        variants: item.fallbackVariants,
      });
    }

    return {
      status: 'unknown',
      availableSizes: [],
      reason: 'fetch_failed',
    };
  }

  function applyStarredGridOrdering(section, classified) {
    const grid = section.querySelector('[data-btl-starred-grid]');
    if (!grid) return;

    const cols = Array.from(grid.querySelectorAll(':scope > [data-btl-starred-col]'));
    if (cols.length === 0) return;

    const baseItems = state.groupRepeats
      ? classified.uniqueStarredCoffees
      : classified.starredOrders;
    const sorted = Logic.sortStarredItems(
      baseItems,
      state.availabilityByProductId,
      state.floatAvailableFirst
    );

    const rankByOrderId = new Map();
    for (let i = 0; i < sorted.length; i++) {
      rankByOrderId.set(sorted[i].orderId, i + 1);
    }

    for (const col of cols) {
      const orderId = col.getAttribute(ORDER_ID_ATTR);
      const rank = rankByOrderId.get(orderId);
      col.style.order = rank ? String(rank) : '';
    }
  }

  function patchAvailabilityInDom(item, availability, classified) {
    const section = document.querySelector(`[${SECTION_ATTR}]`);
    if (!section) return;

    state.isApplyingDom = true;
    try {
      const cards = section.querySelectorAll(`[${PRODUCT_ID_ATTR}]`);
      for (const cardEl of cards) {
        if (cardEl.getAttribute(PRODUCT_ID_ATTR) !== item.productId) continue;
        applyCardAvailabilityVisuals(cardEl, item, availability);
      }

      const summaryEl = section.querySelector(`[${AVAIL_SUMMARY_ATTR}]`);
      updateAvailabilitySummaryPill(summaryEl, classified);

      // Re-apply CSS flex order if "Available first" is active, and refresh filter visibility if "Available now" is active
      if (state.floatAvailableFirst) {
        applyStarredGridOrdering(section, classified);
      }
      if (state.filter.availableOnly) {
        applyActiveFiltersToDom(classified);
      }
    } finally {
      state.isApplyingDom = false;
    }
  }

  function startAsyncAvailabilityChecks(classified) {
    if (!classified || classified.uniqueStarredCoffees.length === 0) return;
    if (state.availabilityClassifiedRef === classified) return;

    state.availabilityClassifiedRef = classified;
    const runId = ++state.availabilityRunId;

    const queue = classified.uniqueStarredCoffees.filter(
      (item) => !state.availabilityByProductId.has(item.productId)
    );
    if (queue.length === 0) return;

    let cursor = 0;
    const workerCount = Math.min(AVAILABILITY_CONCURRENCY, queue.length);

    async function worker() {
      while (cursor < queue.length) {
        if (runId !== state.availabilityRunId || !isOrdersPage()) return;
        const item = queue[cursor++];
        const rawResult = await fetchProductAvailability(item);
        if (runId !== state.availabilityRunId || !isOrdersPage()) return;

        // Track Back-in-Stock transition in localStorage
        const prevHist = readAvailabilityHistory();
        const { history, isBackInStock } = Logic.updateAvailabilityHistory(
          prevHist,
          item.productId,
          rawResult.status,
          Date.now()
        );
        writeAvailabilityHistory(history);

        const enriched = {
          ...rawResult,
          isBackInStock,
        };
        state.availabilityByProductId.set(item.productId, enriched);
        patchAvailabilityInDom(item, enriched, classified);
      }
    }

    for (let i = 0; i < workerCount; i++) {
      worker();
    }
  }

  function buildStarredCardCol(item, domLinkMap) {
    const col = document.createElement('div');
    col.className = 'mb-3 col-12 col-md-6 btl-starred-col';
    col.setAttribute('data-btl-starred-col', 'true');
    col.setAttribute(ORDER_ID_ATTR, item.orderId);
    col.setAttribute(PRODUCT_ID_ATTR, item.productId);

    const originalAnchor = domLinkMap.get(item.orderId) || null;
    const domDetails = extractCardDetailsFromDom(originalAnchor);

    const imageSrc = (domDetails && domDetails.imageSrc) || item.imageSrc;
    const vendorName = (domDetails && domDetails.vendorName) || item.vendorName;
    const coffeeName = (domDetails && domDetails.name) || item.name;
    const dateLabel = (domDetails && domDetails.dateLabel) || item.dateLabel;
    const dateText = (domDetails && domDetails.dateText) || item.dateText;

    const orderUrl = `/order/${encodeURIComponent(item.orderId)}/status`;
    const link = document.createElement('div');
    link.className = 'd-block box-link btl-starred-card-link';
    link.setAttribute('role', 'link');
    link.setAttribute('tabindex', '0');
    link.style.cursor = 'pointer';

    function openOrderStatus(openInNewTab) {
      if (openInNewTab) {
        window.open(orderUrl, '_blank', 'noopener');
        return;
      }
      const targetAnchor = domLinkMap.get(item.orderId);
      if (targetAnchor && document.contains(targetAnchor)) {
        targetAnchor.click();
      } else {
        window.location.assign(orderUrl);
      }
    }

    // Delegate normal card clicks to React's hidden original anchor for instant SPA navigation
    link.addEventListener('click', (event) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.target && event.target.closest('a, button')) return;
      openOrderStatus(Boolean(event.metaKey || event.ctrlKey || event.shiftKey));
    });

    link.addEventListener('auxclick', (event) => {
      if (event.button !== 1) return;
      if (event.target && event.target.closest('a, button')) return;
      event.preventDefault();
      openOrderStatus(true);
    });

    link.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (event.target && event.target !== link && event.target.closest('a, button')) {
        return;
      }
      event.preventDefault();
      openOrderStatus(false);
    });

    const card = document.createElement('div');
    card.className =
      'box flex-row align-items-center justify-content-between card card-body bg-white btl-starred-card';
    card.setAttribute(PRODUCT_ID_ATTR, item.productId);

    const grow = document.createElement('div');
    grow.className = 'flex-grow-1';
    grow.style.minWidth = '0';

    const row = document.createElement('div');
    row.className = 'btl-starred-card-inner';

    const left = document.createElement('div');
    left.className = 'd-flex align-items-center btl-starred-card-main';
    left.style.minWidth = '0';

    if (imageSrc) {
      const img = document.createElement('img');
      img.alt = coffeeName;
      img.className = 'img-fluid mr-2 btl-starred-thumb';
      img.src = imageSrc;
      img.loading = 'lazy';
      left.appendChild(img);
    }

    const textCol = document.createElement('div');
    textCol.style.minWidth = '0';
    textCol.className = 'flex-grow-1';

    const smallWrap = document.createElement('div');
    smallWrap.className = 'small';

    if (vendorName) {
      const vendorEl = document.createElement('div');
      vendorEl.className = 'text-uppercase text-secondary';
      vendorEl.textContent = vendorName;
      smallWrap.appendChild(vendorEl);
    }

    const nameRow = document.createElement('div');
    nameRow.className = 'btl-starred-name-row';

    const strongEl = document.createElement('strong');
    strongEl.textContent = coffeeName;
    nameRow.appendChild(strongEl);

    const heartIcon = document.createElement('i');
    heartIcon.className = 'fa fa-heart btl-inline-heart';
    heartIcon.setAttribute('aria-hidden', 'true');
    heartIcon.title = 'Starred / Loved';
    nameRow.appendChild(heartIcon);

    if (item.orderCount > 1) {
      const repeatBadge = document.createElement('span');
      repeatBadge.className = 'btl-repeat-badge';
      repeatBadge.textContent = `Ordered ${item.orderCount}×`;
      repeatBadge.title = `You ordered this coffee ${item.orderCount} times`;
      nameRow.appendChild(repeatBadge);
    }

    smallWrap.appendChild(nameRow);

    // Feature 5: Expandable Brew Notes / Dial-In Recipes
    if (item.hasNotes) {
      const noteKey = `starred:${item.orderId}`;
      const isExpanded = state.expandedNotes.has(noteKey);

      const noteContainer = document.createElement('div');
      noteContainer.className = 'btl-note-block';

      const noteBody = document.createElement('div');
      noteBody.className = isExpanded
        ? 'btl-note-expanded'
        : 'btl-note-preview';
      const fullTooltip = [item.brewingMethod, item.note]
        .filter(Boolean)
        .join(' — ');
      noteBody.title = fullTooltip;

      if (item.brewingMethod) {
        const methodSpan = document.createElement('span');
        methodSpan.className = 'btl-note-method';
        methodSpan.textContent = `${item.brewingMethod}:`;
        noteBody.appendChild(methodSpan);
      }
      if (item.note) {
        noteBody.appendChild(document.createTextNode(item.note));
      }

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'btl-note-toggle';
      toggleBtn.textContent = isExpanded ? 'Hide note' : 'Read note';
      toggleBtn.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
      toggleBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const nowExpanded = !state.expandedNotes.has(noteKey);
        if (nowExpanded) {
          state.expandedNotes.add(noteKey);
        } else {
          state.expandedNotes.delete(noteKey);
        }
        noteBody.className = nowExpanded
          ? 'btl-note-expanded'
          : 'btl-note-preview';
        toggleBtn.textContent = nowExpanded ? 'Hide note' : 'Read note';
        toggleBtn.setAttribute('aria-expanded', nowExpanded ? 'true' : 'false');
      });

      noteContainer.appendChild(noteBody);
      noteContainer.appendChild(toggleBtn);
      smallWrap.appendChild(noteContainer);
    }

    textCol.appendChild(smallWrap);
    left.appendChild(textCol);
    row.appendChild(left);

    const right = document.createElement('div');
    right.className = 'btl-starred-card-right';

    if (dateText) {
      const dateWrap = document.createElement('div');
      dateWrap.className = 'btl-starred-date';

      const lbl = document.createElement('div');
      lbl.className =
        'extra-small text-uppercase font-weight-thin text-nowrap';
      lbl.textContent = dateLabel || 'Delivered on';

      const val = document.createElement('div');
      val.className = 'small font-weight-bold';
      val.textContent = dateText;

      dateWrap.appendChild(lbl);
      dateWrap.appendChild(val);
      right.appendChild(dateWrap);
    }

    const shopSlot = document.createElement('div');
    shopSlot.className = 'btl-shop-slot';
    shopSlot.setAttribute('data-btl-shop-slot', 'true');
    right.appendChild(shopSlot);

    row.appendChild(right);

    grow.appendChild(row);
    card.appendChild(grow);

    const chevronWrap = document.createElement('div');
    chevronWrap.className = 'pl-2 pl-md-3 text-secondary box-chevron';
    chevronWrap.appendChild(createChevronSvg());
    card.appendChild(chevronWrap);

    applyCardAvailabilityVisuals(
      card,
      item,
      state.availabilityByProductId.get(item.productId) || null
    );

    link.appendChild(card);
    col.appendChild(link);
    return col;
  }

  function buildStarredSection(classified, domLinkMap) {
    const section = document.createElement('section');
    section.className = 'panel-section btl-starred-section';
    section.setAttribute(SECTION_ATTR, 'true');

    const header = document.createElement('header');
    header.className =
      'd-flex justify-content-between align-items-center btl-starred-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'title-wrapper d-flex btl-starred-title-wrap';

    const heading = document.createElement('h5');
    heading.className = 'title mb-0';

    const heartIcon = document.createElement('i');
    heartIcon.className = 'fa fa-heart btl-heart-heading-icon';
    heartIcon.setAttribute('aria-hidden', 'true');
    heading.appendChild(heartIcon);
    heading.appendChild(document.createTextNode('Starred'));

    titleWrap.appendChild(heading);

    const uniqueCount = classified.uniqueStarredCoffees.length;
    const orderCount = classified.starredOrders.length;

    const countPill = document.createElement('span');
    countPill.className = 'btl-count-pill';
    if (orderCount === 0) {
      countPill.textContent = '0';
    } else if (classified.hasDuplicates) {
      countPill.textContent = `${uniqueCount} coffees · ${orderCount} orders`;
    } else {
      countPill.textContent = `${orderCount} ${orderCount === 1 ? 'coffee' : 'coffees'}`;
    }
    titleWrap.appendChild(countPill);

    if (orderCount > 0) {
      const availSummaryPill = document.createElement('span');
      availSummaryPill.setAttribute(AVAIL_SUMMARY_ATTR, 'true');
      updateAvailabilitySummaryPill(availSummaryPill, classified);
      titleWrap.appendChild(availSummaryPill);
    }

    header.appendChild(titleWrap);

    if (orderCount > 0) {
      const controls = document.createElement('div');
      controls.className = 'btl-header-controls';

      // Feature 3: Float Available First toggle
      const floatBtn = document.createElement('button');
      floatBtn.type = 'button';
      floatBtn.className = `btl-filter-pill btl-filter-pill--sm${
        state.floatAvailableFirst ? ' is-active' : ''
      }`;
      floatBtn.textContent = 'Available first';
      floatBtn.title = 'Float currently available & back-in-stock coffees to the top of Starred';
      floatBtn.setAttribute('aria-pressed', state.floatAvailableFirst ? 'true' : 'false');
      floatBtn.addEventListener('click', () => {
        state.floatAvailableFirst = !state.floatAvailableFirst;
        writeBoolPref(PREF_FLOAT_AVAIL_KEY, state.floatAvailableFirst);
        floatBtn.classList.toggle('is-active', state.floatAvailableFirst);
        floatBtn.setAttribute('aria-pressed', state.floatAvailableFirst ? 'true' : 'false');
        state.isApplyingDom = true;
        try {
          applyStarredGridOrdering(section, classified);
        } finally {
          state.isApplyingDom = false;
        }
      });
      controls.appendChild(floatBtn);

      if (classified.hasDuplicates) {
        const segmented = document.createElement('div');
        segmented.className = 'btl-segmented';
        segmented.setAttribute('role', 'group');
        segmented.setAttribute('aria-label', 'Starred display mode');

        const uniqueBtn = document.createElement('button');
        uniqueBtn.type = 'button';
        uniqueBtn.className = `btl-segmented-btn${state.groupRepeats ? ' is-active' : ''}`;
        uniqueBtn.textContent = `Unique (${uniqueCount})`;
        uniqueBtn.addEventListener('click', () => {
          if (!state.groupRepeats) {
            state.groupRepeats = true;
            writeBoolPref(PREF_GROUP_KEY, true);
            state.lastRenderSignature = '';
            renderOrdersPage();
          }
        });

        const allBtn = document.createElement('button');
        allBtn.type = 'button';
        allBtn.className = `btl-segmented-btn${!state.groupRepeats ? ' is-active' : ''}`;
        allBtn.textContent = `All orders (${orderCount})`;
        allBtn.addEventListener('click', () => {
          if (state.groupRepeats) {
            state.groupRepeats = false;
            writeBoolPref(PREF_GROUP_KEY, false);
            state.lastRenderSignature = '';
            renderOrdersPage();
          }
        });

        segmented.appendChild(uniqueBtn);
        segmented.appendChild(allBtn);
        controls.appendChild(segmented);
      }

      const collapseBtn = document.createElement('button');
      collapseBtn.type = 'button';
      collapseBtn.className = 'btl-collapse-btn';
      collapseBtn.textContent = state.collapsed ? 'Show' : 'Hide';
      collapseBtn.addEventListener('click', () => {
        state.collapsed = !state.collapsed;
        writeBoolPref(PREF_COLLAPSE_KEY, state.collapsed);
        state.lastRenderSignature = '';
        renderOrdersPage();
      });
      controls.appendChild(collapseBtn);

      header.appendChild(controls);
    }

    section.appendChild(header);

    if (!state.collapsed) {
      const aside = document.createElement('aside');
      if (orderCount === 0) {
        const empty = document.createElement('div');
        empty.className = 'btl-empty-card';
        empty.textContent =
          'No starred coffees yet. Open any delivered coffee below and tap the heart ("I loved this") to categorize it here.';
        aside.appendChild(empty);
      } else {
        const baseItems = state.groupRepeats
          ? classified.uniqueStarredCoffees
          : classified.starredOrders;
        const sortedItems = Logic.sortStarredItems(
          baseItems,
          state.availabilityByProductId,
          state.floatAvailableFirst
        );

        const grid = document.createElement('div');
        grid.className = 'row';
        grid.setAttribute('data-btl-starred-grid', 'true');
        for (let i = 0; i < sortedItems.length; i++) {
          const col = buildStarredCardCol(sortedItems[i], domLinkMap);
          col.style.order = String(i + 1);
          grid.appendChild(col);
        }
        aside.appendChild(grid);

        const noMatchBanner = document.createElement('div');
        noMatchBanner.className = 'btl-empty-card btl-filter-empty';
        noMatchBanner.setAttribute('data-btl-starred-empty', 'true');
        noMatchBanner.style.display = 'none';
        noMatchBanner.textContent = 'No starred coffees match your current filter.';
        aside.appendChild(noMatchBanner);
      }
      section.appendChild(aside);
    }

    return section;
  }

  /**
   * Feature 9: Collapsible Personal Coffee Stats Panel
   */
  function buildStatsPanel(classified) {
    const panel = document.createElement('div');
    panel.className = 'btl-stats-panel';
    panel.setAttribute(STATS_ATTR, 'true');
    if (!state.statsOpen) {
      panel.style.display = 'none';
    }

    const stats = Logic.computeCoffeeStats(classified);

    const kpiRow = document.createElement('div');
    kpiRow.className = 'btl-stats-kpis';

    const kpis = [
      { label: 'Total Bags', value: String(stats.totalOrders) },
      { label: 'Unique Coffees', value: String(stats.uniqueCoffees) },
      {
        label: 'Starred',
        value: `${stats.starredCoffees} (${stats.starRatePct}%)`,
      },
      {
        label: 'Avg Cadence',
        value:
          stats.avgDaysBetweenOrders !== null
            ? `Every ${stats.avgDaysBetweenOrders}d`
            : '—',
      },
    ];

    for (const kpi of kpis) {
      const box = document.createElement('div');
      box.className = 'btl-kpi-card';
      const val = document.createElement('div');
      val.className = 'btl-kpi-value';
      val.textContent = kpi.value;
      const lbl = document.createElement('div');
      lbl.className = 'btl-kpi-label';
      lbl.textContent = kpi.label;
      box.appendChild(val);
      box.appendChild(lbl);
      kpiRow.appendChild(box);
    }
    panel.appendChild(kpiRow);

    const cols = document.createElement('div');
    cols.className = 'btl-stats-grid';

    // Top Roasters (clickable to filter!)
    const roastersBox = document.createElement('div');
    roastersBox.className = 'btl-stats-col';
    const rTitle = document.createElement('div');
    rTitle.className = 'btl-stats-col-title';
    rTitle.textContent = 'Top Roasters';
    roastersBox.appendChild(rTitle);

    if (stats.topRoasters.length === 0) {
      const none = document.createElement('div');
      none.className = 'btl-stats-empty';
      none.textContent = 'No roaster data yet.';
      roastersBox.appendChild(none);
    } else {
      for (const r of stats.topRoasters) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btl-stats-row-btn';
        btn.title = `Filter orders by ${r.name}`;
        btn.addEventListener('click', () => setSearchQuery(r.name, classified));

        const nameSpan = document.createElement('span');
        nameSpan.className = 'btl-stats-row-name';
        nameSpan.textContent = r.name;

        const rightSpan = document.createElement('span');
        rightSpan.className = 'btl-stats-row-meta';
        rightSpan.textContent = `${r.orders} ${r.orders === 1 ? 'bag' : 'bags'}${
          r.starredCount > 0 ? ` · ♥ ${r.starredCount}` : ''
        }`;

        btn.appendChild(nameSpan);
        btn.appendChild(rightSpan);
        roastersBox.appendChild(btn);
      }
    }
    cols.appendChild(roastersBox);

    // Top Origins (clickable to filter!)
    const originsBox = document.createElement('div');
    originsBox.className = 'btl-stats-col';
    const oTitle = document.createElement('div');
    oTitle.className = 'btl-stats-col-title';
    oTitle.textContent = 'Top Origins';
    originsBox.appendChild(oTitle);

    if (stats.topOrigins.length === 0) {
      const none = document.createElement('div');
      none.className = 'btl-stats-empty';
      none.textContent = 'No origin metadata found.';
      originsBox.appendChild(none);
    } else {
      for (const o of stats.topOrigins) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btl-stats-row-btn';
        btn.title = `Filter orders by ${o.name}`;
        btn.addEventListener('click', () => setSearchQuery(o.name, classified));

        const nameSpan = document.createElement('span');
        nameSpan.className = 'btl-stats-row-name';
        nameSpan.textContent = o.name;

        const rightSpan = document.createElement('span');
        rightSpan.className = 'btl-stats-row-meta';
        rightSpan.textContent = `${o.orders} ${o.orders === 1 ? 'bag' : 'bags'}${
          o.starredCount > 0 ? ` · ${o.starRatePct}% ♥` : ''
        }`;

        btn.appendChild(nameSpan);
        btn.appendChild(rightSpan);
        originsBox.appendChild(btn);
      }
    }
    cols.appendChild(originsBox);

    // Orders by Year bars
    const yearsBox = document.createElement('div');
    yearsBox.className = 'btl-stats-col';
    const yTitle = document.createElement('div');
    yTitle.className = 'btl-stats-col-title';
    yTitle.textContent = 'Bags by Year';
    yearsBox.appendChild(yTitle);

    const maxYearCount = stats.ordersByYear.reduce(
      (max, entry) => Math.max(max, entry.count),
      1
    );
    for (const entry of stats.ordersByYear) {
      const row = document.createElement('div');
      row.className = 'btl-year-bar-row';

      const yr = document.createElement('span');
      yr.className = 'btl-year-bar-label';
      yr.textContent = entry.year;

      const track = document.createElement('div');
      track.className = 'btl-year-bar-track';

      const fill = document.createElement('div');
      fill.className = 'btl-year-bar-fill';
      fill.style.width = `${Math.max(8, Math.round((entry.count / maxYearCount) * 100))}%`;
      track.appendChild(fill);

      const cnt = document.createElement('span');
      cnt.className = 'btl-year-bar-count';
      cnt.textContent = String(entry.count);

      row.appendChild(yr);
      row.appendChild(track);
      row.appendChild(cnt);
      yearsBox.appendChild(row);
    }
    cols.appendChild(yearsBox);

    panel.appendChild(cols);
    return panel;
  }

  function setSearchQuery(text, classified) {
    state.filter.query = text;
    const input = document.querySelector(`[${TOOLBAR_ATTR}] .btl-search-input`);
    if (input) {
      input.value = text;
    }
    updateToolbarVisualState();
    applyActiveFiltersToDom(classified);
  }

  function updateToolbarVisualState() {
    const bar = document.querySelector(`[${TOOLBAR_ATTR}]`);
    if (!bar) return;

    const clearBtn = bar.querySelector('.btl-search-clear');
    if (clearBtn) {
      clearBtn.style.display = state.filter.query ? '' : 'none';
    }

    const pills = bar.querySelectorAll('[data-btl-filter-key]');
    for (const pill of pills) {
      const key = pill.getAttribute('data-btl-filter-key');
      const active = Boolean(state.filter[key]);
      pill.classList.toggle('is-active', active);
      pill.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    const resetBtn = bar.querySelector('[data-btl-filter-reset]');
    if (resetBtn) {
      resetBtn.style.display = hasActiveOrderFilter() ? '' : 'none';
    }

    const statsBtn = bar.querySelector('[data-btl-stats-toggle]');
    if (statsBtn) {
      statsBtn.classList.toggle('is-active', state.statsOpen);
      statsBtn.setAttribute('aria-expanded', state.statsOpen ? 'true' : 'false');
    }

    const statsPanel = document.querySelector(`[${STATS_ATTR}]`);
    if (statsPanel) {
      statsPanel.style.display = state.statsOpen ? '' : 'none';
    }
  }

  /**
   * Feature 1, 8, 9: Top Search, Filter, Stats, and Journal Export toolbar on /orders
   */
  function buildOrdersToolbar(classified) {
    const wrap = document.createElement('div');
    wrap.className = 'btl-orders-toolbar';
    wrap.setAttribute(TOOLBAR_ATTR, 'true');

    const topRow = document.createElement('div');
    topRow.className = 'btl-toolbar-top';

    // Search input box
    const searchWrap = document.createElement('div');
    searchWrap.className = 'btl-search-wrap';

    const searchIcon = document.createElement('i');
    searchIcon.className = 'fa fa-search btl-search-icon';
    searchIcon.setAttribute('aria-hidden', 'true');
    searchWrap.appendChild(searchIcon);

    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'btl-search-input';
    input.placeholder = 'Search coffees, roasters, origins, tasting notes…';
    input.value = state.filter.query;
    input.setAttribute('aria-label', 'Search orders');
    input.addEventListener('input', () => {
      state.filter.query = input.value;
      updateToolbarVisualState();
      applyActiveFiltersToDom(classified);
    });
    searchWrap.appendChild(input);

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'btl-search-clear';
    clearBtn.textContent = '×';
    clearBtn.title = 'Clear search';
    clearBtn.setAttribute('aria-label', 'Clear search');
    clearBtn.style.display = state.filter.query ? '' : 'none';
    clearBtn.addEventListener('click', () => {
      state.filter.query = '';
      input.value = '';
      input.focus();
      updateToolbarVisualState();
      applyActiveFiltersToDom(classified);
    });
    searchWrap.appendChild(clearBtn);

    topRow.appendChild(searchWrap);

    // Right-side actions: Stats + Export Journal
    const actions = document.createElement('div');
    actions.className = 'btl-toolbar-actions';

    const statsBtn = document.createElement('button');
    statsBtn.type = 'button';
    statsBtn.className = `btl-action-btn${state.statsOpen ? ' is-active' : ''}`;
    statsBtn.setAttribute('data-btl-stats-toggle', 'true');
    statsBtn.setAttribute('aria-expanded', state.statsOpen ? 'true' : 'false');
    statsBtn.textContent = 'Stats';
    statsBtn.title = 'Toggle personal coffee stats';
    statsBtn.addEventListener('click', () => {
      state.statsOpen = !state.statsOpen;
      writeBoolPref(PREF_STATS_OPEN_KEY, state.statsOpen);
      updateToolbarVisualState();
    });
    actions.appendChild(statsBtn);

    // Feature 8: Export Journal dropdown (CSV / Markdown)
    const exportWrap = document.createElement('div');
    exportWrap.className = 'btl-export-wrap';

    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'btl-action-btn';
    exportBtn.textContent = 'Export ▾';
    exportBtn.title = 'Export your coffee tasting journal';
    exportBtn.setAttribute('aria-haspopup', 'menu');
    exportBtn.setAttribute('aria-expanded', 'false');

    const exportMenu = document.createElement('div');
    exportMenu.className = 'btl-export-menu';
    exportMenu.setAttribute('role', 'menu');
    exportMenu.style.display = 'none';

    const csvItem = document.createElement('button');
    csvItem.type = 'button';
    csvItem.className = 'btl-export-menu-item';
    csvItem.setAttribute('role', 'menuitem');
    csvItem.textContent = 'Download CSV (.csv)';
    csvItem.addEventListener('click', () => {
      const today = new Date().toISOString().slice(0, 10);
      const csv = Logic.exportOrdersToCsv(classified.orderItems);
      triggerDownload(
        `bottomless-coffee-journal-${today}.csv`,
        `\uFEFF${csv}`,
        'text/csv;charset=utf-8'
      );
      exportMenu.style.display = 'none';
      exportBtn.setAttribute('aria-expanded', 'false');
    });

    const mdItem = document.createElement('button');
    mdItem.type = 'button';
    mdItem.className = 'btl-export-menu-item';
    mdItem.setAttribute('role', 'menuitem');
    mdItem.textContent = 'Download Markdown (.md)';
    mdItem.addEventListener('click', () => {
      const today = new Date().toISOString().slice(0, 10);
      const md = Logic.exportOrdersToMarkdown(classified);
      triggerDownload(
        `bottomless-coffee-journal-${today}.md`,
        md,
        'text/markdown;charset=utf-8'
      );
      exportMenu.style.display = 'none';
      exportBtn.setAttribute('aria-expanded', 'false');
    });

    exportMenu.appendChild(csvItem);
    exportMenu.appendChild(mdItem);

    exportBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const willOpen = exportMenu.style.display === 'none';
      exportMenu.style.display = willOpen ? '' : 'none';
      exportBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    });

    exportWrap.appendChild(exportBtn);
    exportWrap.appendChild(exportMenu);
    actions.appendChild(exportWrap);

    topRow.appendChild(actions);
    wrap.appendChild(topRow);

    // Filter pills row
    const filterRow = document.createElement('div');
    filterRow.className = 'btl-toolbar-filters';

    const pillDefs = [
      {
        key: 'availableOnly',
        label: 'Available now',
        title: 'Show only coffees currently available to reorder',
      },
      {
        key: 'hasNotesOnly',
        label: 'Has notes',
        title: 'Show only coffees where you saved brewing/tasting notes',
      },
      {
        key: 'dislikedOnly',
        label: 'Disliked',
        title: 'Show coffees marked "Don\'t send me this again"',
      },
    ];

    for (const def of pillDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btl-filter-pill${state.filter[def.key] ? ' is-active' : ''}`;
      btn.setAttribute('data-btl-filter-key', def.key);
      btn.setAttribute('aria-pressed', state.filter[def.key] ? 'true' : 'false');
      btn.textContent = def.label;
      btn.title = def.title;
      btn.addEventListener('click', () => {
        state.filter[def.key] = !state.filter[def.key];
        updateToolbarVisualState();
        applyActiveFiltersToDom(classified);
      });
      filterRow.appendChild(btn);
    }

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'btl-filter-reset';
    resetBtn.setAttribute('data-btl-filter-reset', 'true');
    resetBtn.textContent = 'Reset filters';
    resetBtn.style.display = hasActiveOrderFilter() ? '' : 'none';
    resetBtn.addEventListener('click', () => {
      state.filter.query = '';
      state.filter.availableOnly = false;
      state.filter.hasNotesOnly = false;
      state.filter.dislikedOnly = false;
      input.value = '';
      updateToolbarVisualState();
      applyActiveFiltersToDom(classified);
    });
    filterRow.appendChild(resetBtn);

    const statusText = document.createElement('span');
    statusText.className = 'btl-filter-status';
    statusText.setAttribute('data-btl-filter-status', 'true');
    filterRow.appendChild(statusText);

    wrap.appendChild(filterRow);
    return wrap;
  }

  function applyActiveFiltersToDom(classified) {
    const { historySection } = findPanelSections();
    const starredSection = document.querySelector(`[${SECTION_ATTR}]`);
    const filtering = hasActiveOrderFilter();

    let visibleStarred = 0;
    let visibleHistory = 0;

    state.isApplyingDom = true;
    try {
      // 1. Filter Starred cards
      if (starredSection) {
        const starredCols = starredSection.querySelectorAll('[data-btl-starred-col]');
        for (const col of starredCols) {
          const orderId = col.getAttribute(ORDER_ID_ATTR);
          const item =
            classified.uniqueStarredCoffees.find((it) => it.orderId === orderId) ||
            classified.orderItemById.get(orderId);
          const match = !filtering
            ? true
            : Logic.matchesOrderFilter(item, state.filter, state.availabilityByProductId);
          col.classList.toggle(HIDDEN_ORDER_CLASS, !match);
          if (match) visibleStarred += 1;
        }

        const emptyBanner = starredSection.querySelector('[data-btl-starred-empty]');
        if (emptyBanner) {
          emptyBanner.style.display =
            filtering && visibleStarred === 0 && starredCols.length > 0 ? '' : 'none';
        }
      }

      // 2. Filter History cards (keeping starred orders hidden from History as usual)
      if (historySection) {
        const aside = historySection.querySelector('aside');
        if (aside) {
          const links = aside.querySelectorAll('a.box-link[href*="/order/"]');
          for (const anchor of links) {
            const orderId = Logic.extractOrderIdFromHref(anchor.getAttribute('href'));
            if (!orderId) continue;

            const col = anchor.closest('.col-12, .col-md-6') || anchor.parentElement;
            const isStarred = classified.starredOrderIds.has(orderId);
            const item = classified.orderItemById.get(orderId);

            let hide = isStarred;
            if (!hide && filtering) {
              hide = !Logic.matchesOrderFilter(
                item,
                state.filter,
                state.availabilityByProductId
              );
            }

            if (col) {
              col.classList.toggle(HIDDEN_ORDER_CLASS, hide);
            }
            if (!hide) visibleHistory += 1;
          }

          // Hide year groups whose cards are all hidden
          const rows = aside.querySelectorAll(':scope > div.row');
          for (const row of rows) {
            const cols = Array.from(row.children);
            const hasVisible = cols.some(
              (child) => !child.classList.contains(HIDDEN_ORDER_CLASS)
            );
            row.classList.toggle(HIDDEN_GROUP_CLASS, !hasVisible);

            const prev = row.previousElementSibling;
            if (prev && prev.tagName === 'H5') {
              prev.classList.toggle(HIDDEN_GROUP_CLASS, !hasVisible);
            }
          }

          // Update History header badge count
          const titleWrap = historySection.querySelector('header .title-wrapper');
          if (titleWrap) {
            let meta = titleWrap.querySelector('.btl-history-meta');
            if (classified.starredOrders.length > 0 || filtering) {
              if (!meta) {
                meta = document.createElement('span');
                meta.className = 'btl-history-meta';
                titleWrap.appendChild(meta);
              }
              meta.textContent = filtering
                ? `Matching (${visibleHistory})`
                : `Other orders (${visibleHistory})`;
            } else if (meta) {
              meta.remove();
            }
          }
        }
      }

      // 3. Update toolbar live match count
      const statusEl = document.querySelector(`[${TOOLBAR_ATTR}] [data-btl-filter-status]`);
      if (statusEl) {
        if (filtering) {
          const totalMatch = visibleStarred + visibleHistory;
          statusEl.textContent = `${totalMatch} ${
            totalMatch === 1 ? 'match' : 'matches'
          } (${visibleStarred} starred · ${visibleHistory} history)`;
        } else {
          statusEl.textContent = '';
        }
      }
    } finally {
      state.isApplyingDom = false;
    }
  }

  function updateHistorySection(historySection, classified) {
    const aside = historySection.querySelector('aside');
    if (!aside) return new Map();

    const domLinkMap = new Map();

    const links = aside.querySelectorAll('a.box-link[href*="/order/"]');
    for (const anchor of links) {
      const orderId = Logic.extractOrderIdFromHref(anchor.getAttribute('href'));
      if (!orderId) continue;

      domLinkMap.set(orderId, anchor);

      const item = classified.orderItemById.get(orderId);
      const isDisliked = classified.dislikedOrderIds.has(orderId);

      // Add a subtle non-intrusive badge on disliked orders in History
      const existingDislikeBadge = anchor.querySelector('.btl-disliked-badge');
      if (isDisliked && !existingDislikeBadge) {
        const strongEl = anchor.querySelector('strong');
        if (strongEl) {
          const badge = document.createElement('span');
          badge.className = 'btl-disliked-badge';
          badge.title = "Don't send me this again";
          const icon = document.createElement('i');
          icon.className = 'fa fa-ban';
          icon.setAttribute('aria-hidden', 'true');
          badge.appendChild(icon);
          strongEl.insertAdjacentElement('afterend', badge);
        }
      } else if (!isDisliked && existingDislikeBadge) {
        existingDislikeBadge.remove();
      }

      // Feature 5: Expandable note toggle on History cards that have saved notes
      const existingNoteWrap = anchor.querySelector('.btl-history-note-wrap');
      if (item && item.hasNotes && !existingNoteWrap) {
        const smallContainer = anchor.querySelector('.small');
        if (smallContainer) {
          const noteKey = `history:${orderId}`;
          const noteWrap = document.createElement('div');
          noteWrap.className = 'btl-history-note-wrap';

          const noteBody = document.createElement('div');
          noteBody.className = 'btl-note-expanded';
          noteBody.style.display = state.expandedNotes.has(noteKey) ? '' : 'none';
          if (item.brewingMethod) {
            const m = document.createElement('span');
            m.className = 'btl-note-method';
            m.textContent = `${item.brewingMethod}:`;
            noteBody.appendChild(m);
          }
          if (item.note) {
            noteBody.appendChild(document.createTextNode(item.note));
          }

          const toggleBtn = document.createElement('button');
          toggleBtn.type = 'button';
          toggleBtn.className = 'btl-note-toggle';
          toggleBtn.textContent = state.expandedNotes.has(noteKey)
            ? 'Hide note'
            : 'Read note';
          toggleBtn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            const open = !state.expandedNotes.has(noteKey);
            if (open) {
              state.expandedNotes.add(noteKey);
            } else {
              state.expandedNotes.delete(noteKey);
            }
            noteBody.style.display = open ? '' : 'none';
            toggleBtn.textContent = open ? 'Hide note' : 'Read note';
          });

          noteWrap.appendChild(toggleBtn);
          noteWrap.appendChild(noteBody);
          smallContainer.appendChild(noteWrap);
        }
      }
    }

    return domLinkMap;
  }

  function updateInProgressSection(inProgressSection, classified) {
    if (!inProgressSection) return;

    const inTransitionById = new Map();
    for (const order of state.inTransitionOrders) {
      if (order && order._id) {
        inTransitionById.set(String(order._id), order);
      }
    }

    const links = inProgressSection.querySelectorAll('a.box-link[href*="/order/"]');
    for (const anchor of links) {
      const orderId = Logic.extractOrderIdFromHref(anchor.getAttribute('href'));
      if (!orderId) continue;

      const order = inTransitionById.get(orderId) || classified.orderById.get(orderId);
      const product = Logic.getOrderProduct(order);
      const productId = product && product._id ? String(product._id) : null;
      const isStarredCoffee =
        Boolean(order && order.product_feedback && order.product_feedback.like === true) ||
        classified.starredOrderIds.has(orderId) ||
        (productId && classified.starredProductIds.has(productId));

      const existingBadge = anchor.querySelector('.btl-inprogress-starred');
      if (isStarredCoffee && !existingBadge) {
        const strongEl = anchor.querySelector('strong');
        if (strongEl) {
          const badge = document.createElement('span');
          badge.className = 'btl-inprogress-starred';
          badge.title = 'Previously starred coffee';
          const icon = document.createElement('i');
          icon.className = 'fa fa-heart text-danger';
          icon.setAttribute('aria-hidden', 'true');
          badge.appendChild(icon);
          badge.appendChild(document.createTextNode('Starred'));
          strongEl.insertAdjacentElement('afterend', badge);
        }
      } else if (!isStarredCoffee && existingBadge) {
        existingBadge.remove();
      }
    }
  }

  function cleanupOrdersUi() {
    state.isApplyingDom = true;
    try {
      const injected = document.querySelectorAll(
        `[${SECTION_ATTR}], [${TOOLBAR_ATTR}], [${STATS_ATTR}]`
      );
      for (const el of injected) el.remove();

      const metas = document.querySelectorAll(
        '.btl-history-meta, .btl-disliked-badge, .btl-inprogress-starred, .btl-history-note-wrap'
      );
      for (const el of metas) el.remove();

      const hidden = document.querySelectorAll(
        `.${HIDDEN_ORDER_CLASS}, .${HIDDEN_GROUP_CLASS}`
      );
      for (const el of hidden) {
        el.classList.remove(HIDDEN_ORDER_CLASS, HIDDEN_GROUP_CLASS);
      }
    } finally {
      state.isApplyingDom = false;
      state.lastRenderSignature = '';
    }
  }

  function renderOrdersPage() {
    if (!isOrdersPage() || !state.classified) return;

    const { inProgressSection, historySection } = findPanelSections();
    if (!historySection) return;

    const historyLinksCount = historySection.querySelectorAll(
      'aside a.box-link[href*="/order/"]'
    ).length;
    if (historyLinksCount === 0 && state.classified.totalOrders > 0) {
      return;
    }

    const signature = [
      historyLinksCount,
      state.classified.starredOrders.length,
      state.classified.uniqueStarredCoffees.length,
      state.groupRepeats ? 'u' : 'a',
      state.collapsed ? 'c' : 'e',
      Boolean(document.querySelector(`[${SECTION_ATTR}]`)) ? '1' : '0',
      Boolean(document.querySelector(`[${TOOLBAR_ATTR}]`)) ? '1' : '0',
    ].join(':');

    if (signature === state.lastRenderSignature) return;

    state.isApplyingDom = true;
    try {
      const domLinkMap = updateHistorySection(historySection, state.classified);
      updateInProgressSection(inProgressSection, state.classified);

      // Anchor point at top of /orders (before In Progress if present, else before History)
      const topAnchor = inProgressSection || historySection;

      // Keep toolbar mounted across updates so search input never loses focus
      if (!document.querySelector(`[${TOOLBAR_ATTR}]`)) {
        const toolbar = buildOrdersToolbar(state.classified);
        topAnchor.insertAdjacentElement('beforebegin', toolbar);
      }

      // Stats panel directly beneath toolbar
      const toolbarEl = document.querySelector(`[${TOOLBAR_ATTR}]`);
      const existingStats = document.querySelector(`[${STATS_ATTR}]`);
      const newStats = buildStatsPanel(state.classified);
      if (existingStats) {
        existingStats.replaceWith(newStats);
      } else if (toolbarEl) {
        toolbarEl.insertAdjacentElement('afterend', newStats);
      }

      // Starred section directly before History
      const newSection = buildStarredSection(state.classified, domLinkMap);
      const existingSection = document.querySelector(`[${SECTION_ATTR}]`);
      if (existingSection && existingSection.parentElement === historySection.parentElement) {
        existingSection.replaceWith(newSection);
      } else {
        if (existingSection) existingSection.remove();
        historySection.insertAdjacentElement('beforebegin', newSection);
      }

      state.lastRenderSignature = [
        historyLinksCount,
        state.classified.starredOrders.length,
        state.classified.uniqueStarredCoffees.length,
        state.groupRepeats ? 'u' : 'a',
        state.collapsed ? 'c' : 'e',
        '1',
        '1',
      ].join(':');
    } finally {
      state.isApplyingDom = false;
    }

    // Apply any active search/filter criteria immediately
    applyActiveFiltersToDom(state.classified);

    // Kick off non-blocking live availability checks after the Starred section is already rendered
    startAsyncAvailabilityChecks(state.classified);
  }

  async function syncWithRoute() {
    const currentPath = window.location.pathname;
    const routeChanged = currentPath !== state.lastPathname;
    const prevPath = state.lastPathname;
    state.lastPathname = currentPath;

    const onOrders = isOrdersPage();
    const onShop = isShopPage();

    if (routeChanged) {
      if (!onOrders && prevPath.replace(/\/+$/, '') === '/orders') {
        cleanupOrdersUi();
        // Reset per-visit cache when leaving /orders so newly starred coffees refresh on return
        state.classified = null;
        state.availabilityByProductId.clear();
        state.availabilityClassifiedRef = null;
        state.availabilityRunId += 1;
      }
      if (!onShop && ShopModule) {
        ShopModule.cleanupShop();
      }
    }

    if (onOrders) {
      if (routeChanged) {
        state.lastRenderSignature = '';
        await loadOrdersData(true);
      } else if (!state.classified) {
        await loadOrdersData(false);
      }
      renderOrdersPage();
      return;
    }

    if (onShop && ShopModule) {
      if (!state.classified) {
        await loadOrdersData(false);
      }
      ShopModule.syncShop(state.classified);
    }
  }

  function scheduleSync() {
    if (state.isApplyingDom || (ShopModule && ShopModule.isApplyingDom())) return;
    if (state.scheduledTimer !== null) return;
    state.scheduledTimer = window.setTimeout(() => {
      state.scheduledTimer = null;
      syncWithRoute();
    }, 60);
  }

  function startObserver() {
    const root = document.getElementById('root') || document.body;
    if (!root) return;

    const observer = new MutationObserver(() => {
      if (state.isApplyingDom || (ShopModule && ShopModule.isApplyingDom())) return;
      scheduleSync();
    });

    observer.observe(root, {
      childList: true,
      subtree: true,
    });

    window.addEventListener('popstate', scheduleSync);
    window.addEventListener('focus', () => {
      if (isOrdersPage()) {
        state.lastRenderSignature = '';
        loadOrdersData(true).then(renderOrdersPage);
      } else if (isShopPage() && ShopModule) {
        loadOrdersData(true).then(() => ShopModule.syncShop(state.classified));
      }
    });

    // Close open export dropdown or mobile tooltips on outside click
    document.addEventListener('click', (event) => {
      const target = event.target;
      const openMenus = document.querySelectorAll('.btl-export-menu');
      for (const menu of openMenus) {
        if (menu.style.display !== 'none' && !menu.parentElement.contains(target)) {
          menu.style.display = 'none';
          const btn = menu.parentElement.querySelector('.btl-action-btn');
          if (btn) btn.setAttribute('aria-expanded', 'false');
        }
      }
      if (!target.closest || !target.closest('.btl-shop-btn--unavailable')) {
        closeAllMobileTooltips(null);
      }
    });
  }

  startObserver();
  syncWithRoute();
})();
