(function (root) {
  'use strict';

  const Logic = root.BottomlessStarredLogic;
  if (!Logic) return;

  const TOOLBAR_ATTR = 'data-btl-shop-toolbar';
  const HIDDEN_SHOP_CLASS = 'btl-hidden-shop-card';
  const PREF_KEY = 'btl_shop_filters_v1';

  const shopState = {
    filters: loadShopPrefs(),
    cardMetaCache: new WeakMap(),
    isApplyingDom: false,
    lastCardCount: -1,
    lastClassifiedRef: null,
  };

  function loadShopPrefs() {
    const defaults = {
      hideTried: false,
      hideDisliked: false,
      starredRoastersOnly: false,
      myStarredOnly: false,
      priceSort: 'off', // 'off' | 'asc' | 'desc'
    };
    try {
      const raw = window.localStorage.getItem(PREF_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return { ...defaults, ...parsed };
      }
    } catch (_) {
      // Ignore storage errors
    }
    return defaults;
  }

  function saveShopPrefs() {
    try {
      window.localStorage.setItem(PREF_KEY, JSON.stringify(shopState.filters));
    } catch (_) {
      // Ignore storage errors
    }
  }

  function extractCardData(colEl) {
    const cached = shopState.cardMetaCache.get(colEl);
    if (cached) return cached;

    const rawId = colEl.id || '';
    const productId = rawId.startsWith('shop-product-')
      ? rawId.slice('shop-product-'.length)
      : '';

    const vendorLink = colEl.querySelector('.product-card-vendor a');
    const vendorName = vendorLink
      ? vendorLink.textContent.trim()
      : (colEl.querySelector('.product-card-vendor')?.textContent || '').trim();
    const vendorKey = Logic.normalizeVendorName(vendorName);

    const productLink = colEl.querySelector('.product-card-product a[href*="/products/"]');
    const slug = productLink
      ? Logic.extractProductSlugFromHref(productLink.getAttribute('href')) || ''
      : '';

    // Parse displayed variants for $/oz calculations
    const variantOptions = colEl.querySelectorAll('.variants .btn-option');
    let bestPerOz = Infinity;
    let bestPerOzFormatted = '';
    let activePerOz = null;
    let activePerOzFormatted = '';
    const parsedVariants = [];

    for (const opt of variantOptions) {
      const flexRow = opt.querySelector('.d-flex.flex-grow-1.justify-content-between');
      if (!flexRow) continue;

      const sizeDiv = flexRow.firstElementChild;
      const priceDiv = flexRow.querySelector('.product-price');
      if (!sizeDiv || !priceDiv) continue;

      const sizeText = sizeDiv.textContent.trim();
      // Pick the member/active price (non-strikethrough span), or fallback to full price text
      const priceSpans = Array.from(priceDiv.querySelectorAll('span')).filter(
        (sp) =>
          !sp.classList.contains('text-strikethrough') &&
          !sp.classList.contains('btl-shop-variant-oz')
      );
      const priceText =
        priceSpans.length > 0
          ? priceSpans[priceSpans.length - 1].textContent.trim()
          : priceDiv.textContent.trim();

      const calc = Logic.computePricePerOz(priceText, sizeText);
      if (calc) {
        parsedVariants.push({ priceDiv, calc });
        if (calc.perOz < bestPerOz) {
          bestPerOz = calc.perOz;
          bestPerOzFormatted = calc.formatted;
        }
        if (opt.classList.contains('btn-option-active')) {
          activePerOz = calc.perOz;
          activePerOzFormatted = calc.formatted;
        }
      }
    }

    const data = {
      productId,
      slug,
      vendorName,
      vendorKey,
      parsedVariants,
      bestPerOz: Number.isFinite(bestPerOz) ? bestPerOz : null,
      bestPerOzFormatted,
      activePerOz,
      activePerOzFormatted,
    };

    shopState.cardMetaCache.set(colEl, data);
    return data;
  }

  function injectVariantPricePerOz(cardData) {
    for (const entry of cardData.parsedVariants) {
      const { priceDiv, calc } = entry;
      if (!priceDiv || priceDiv.querySelector('.btl-shop-variant-oz')) continue;
      const badge = document.createElement('span');
      badge.className = 'btl-shop-variant-oz';
      badge.textContent = calc.formatted;
      badge.title = `${calc.formatted} (${calc.ounces.toFixed(1).replace(/\.0$/, '')} oz)`;
      priceDiv.appendChild(badge);
    }
  }

  function injectCardBadges(colEl, cardData, historyRecord, isStarredRoaster) {
    const infoCol = colEl.querySelector('.col-8.col-md-5') || colEl.querySelector('.product-card-parameters')?.parentElement;
    if (!infoCol) return;

    let metaRow = infoCol.querySelector('.btl-shop-card-meta');
    const shouldHaveBadges = Boolean(
      historyRecord || isStarredRoaster || cardData.bestPerOzFormatted
    );

    if (!shouldHaveBadges) {
      if (metaRow) metaRow.remove();
      return;
    }

    if (!metaRow) {
      metaRow = document.createElement('div');
      metaRow.className = 'btl-shop-card-meta';
      const paramsEl = infoCol.querySelector('.product-card-parameters');
      if (paramsEl) {
        paramsEl.insertAdjacentElement('afterend', metaRow);
      } else {
        infoCol.appendChild(metaRow);
      }
    }

    const sig = [
      historyRecord ? `${historyRecord.orderCount}:${historyRecord.isStarred}:${historyRecord.isDisliked}` : 'none',
      isStarredRoaster ? 'sr' : '',
      cardData.bestPerOzFormatted || '',
    ].join('|');

    if (metaRow.getAttribute('data-btl-sig') === sig) return;
    metaRow.setAttribute('data-btl-sig', sig);
    metaRow.textContent = '';

    if (historyRecord && historyRecord.isStarred) {
      const pill = document.createElement('span');
      pill.className = 'btl-shop-badge btl-shop-badge--starred';
      const icon = document.createElement('i');
      icon.className = 'fa fa-heart';
      icon.setAttribute('aria-hidden', 'true');
      pill.appendChild(icon);
      pill.appendChild(document.createTextNode(' Starred'));
      if (historyRecord.note || historyRecord.brewingMethod) {
        pill.title = [historyRecord.brewingMethod, historyRecord.note]
          .filter(Boolean)
          .join(' — ');
      }
      metaRow.appendChild(pill);
    }

    if (historyRecord && historyRecord.isDisliked) {
      const pill = document.createElement('span');
      pill.className = 'btl-shop-badge btl-shop-badge--disliked';
      const icon = document.createElement('i');
      icon.className = 'fa fa-ban';
      icon.setAttribute('aria-hidden', 'true');
      pill.appendChild(icon);
      pill.appendChild(document.createTextNode(' Disliked'));
      pill.title = "Previously marked: Don't send me this again";
      metaRow.appendChild(pill);
    }

    if (historyRecord && historyRecord.orderCount > 0) {
      const pill = document.createElement('span');
      pill.className = 'btl-shop-badge btl-shop-badge--ordered';
      pill.textContent =
        historyRecord.orderCount > 1
          ? `Ordered ${historyRecord.orderCount}×`
          : 'Tried before';
      const tipParts = [];
      if (historyRecord.latestDateText) {
        tipParts.push(`Last delivered ${historyRecord.latestDateText}`);
      }
      if (historyRecord.brewingMethod || historyRecord.note) {
        tipParts.push(
          [historyRecord.brewingMethod, historyRecord.note]
            .filter(Boolean)
            .join(': ')
        );
      }
      if (tipParts.length > 0) {
        pill.title = tipParts.join(' · ');
      }
      metaRow.appendChild(pill);
    }

    if (isStarredRoaster && !(historyRecord && historyRecord.isStarred)) {
      const pill = document.createElement('span');
      pill.className = 'btl-shop-badge btl-shop-badge--roaster';
      pill.textContent = '★ Starred roaster';
      pill.title = `You've starred coffee from ${cardData.vendorName}`;
      metaRow.appendChild(pill);
    }

    if (cardData.bestPerOzFormatted) {
      const pill = document.createElement('span');
      pill.className = 'btl-shop-badge btl-shop-badge--price';
      pill.textContent =
        cardData.parsedVariants.length > 1
          ? `From ${cardData.bestPerOzFormatted}`
          : cardData.bestPerOzFormatted;
      pill.title = 'Lowest member price per ounce across available bag sizes';
      metaRow.appendChild(pill);
    }

    // Inline tasting note snippet if the user wrote a note for this coffee
    if (historyRecord && (historyRecord.note || historyRecord.brewingMethod)) {
      const noteDiv = document.createElement('div');
      noteDiv.className = 'btl-shop-note-snippet';
      const fullText = [historyRecord.brewingMethod, historyRecord.note]
        .filter(Boolean)
        .join(': ');
      noteDiv.title = fullText;
      if (historyRecord.brewingMethod) {
        const m = document.createElement('span');
        m.className = 'btl-note-method';
        m.textContent = `${historyRecord.brewingMethod}:`;
        noteDiv.appendChild(m);
      }
      if (historyRecord.note) {
        noteDiv.appendChild(document.createTextNode(historyRecord.note));
      }
      metaRow.appendChild(noteDiv);
    }
  }

  function buildShopToolbar(classified, onChange) {
    const bar = document.createElement('div');
    bar.className = 'btl-shop-toolbar';
    bar.setAttribute(TOOLBAR_ATTR, 'true');

    const leftGroup = document.createElement('div');
    leftGroup.className = 'btl-shop-toolbar-group';

    const label = document.createElement('span');
    label.className = 'btl-shop-toolbar-label';
    label.textContent = 'My Filters:';
    leftGroup.appendChild(label);

    const filterDefs = [
      { key: 'hideTried', label: 'Hide tried', title: 'Hide coffees you have previously ordered' },
      { key: 'hideDisliked', label: 'Hide disliked', title: "Hide coffees marked \"Don't send me this again\"" },
      {
        key: 'starredRoastersOnly',
        label: 'Starred roasters',
        title: `Show coffees from roasters you've starred (${classified ? classified.starredRoasters.size : 0} roasters)`,
      },
      { key: 'myStarredOnly', label: '♥ My starred', title: 'Show only coffees you have previously starred' },
    ];

    for (const def of filterDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btl-filter-pill${shopState.filters[def.key] ? ' is-active' : ''}`;
      btn.textContent = def.label;
      btn.title = def.title;
      btn.setAttribute('aria-pressed', shopState.filters[def.key] ? 'true' : 'false');
      btn.addEventListener('click', () => {
        shopState.filters[def.key] = !shopState.filters[def.key];
        // Mutually exclusive convenience: turning on "My starred" disables "Hide tried"
        if (def.key === 'myStarredOnly' && shopState.filters.myStarredOnly) {
          shopState.filters.hideTried = false;
        } else if (def.key === 'hideTried' && shopState.filters.hideTried) {
          shopState.filters.myStarredOnly = false;
        }
        saveShopPrefs();
        onChange();
      });
      leftGroup.appendChild(btn);
    }

    bar.appendChild(leftGroup);

    const rightGroup = document.createElement('div');
    rightGroup.className = 'btl-shop-toolbar-group btl-shop-toolbar-right';

    const sortWrap = document.createElement('div');
    sortWrap.className = 'btl-segmented';
    sortWrap.setAttribute('role', 'group');
    sortWrap.setAttribute('aria-label', 'Sort by price per ounce');

    const sortModes = [
      { value: 'off', label: '$/oz: Default' },
      { value: 'asc', label: '$/oz Low → High' },
      { value: 'desc', label: '$/oz High → Low' },
    ];

    for (const mode of sortModes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btl-segmented-btn${shopState.filters.priceSort === mode.value ? ' is-active' : ''}`;
      btn.textContent = mode.label;
      btn.addEventListener('click', () => {
        if (shopState.filters.priceSort !== mode.value) {
          shopState.filters.priceSort = mode.value;
          saveShopPrefs();
          onChange();
        }
      });
      sortWrap.appendChild(btn);
    }

    rightGroup.appendChild(sortWrap);

    const countEl = document.createElement('span');
    countEl.className = 'btl-shop-count';
    countEl.setAttribute('data-btl-shop-count', 'true');
    rightGroup.appendChild(countEl);

    bar.appendChild(rightGroup);
    return bar;
  }

  function renderShopPage(classified) {
    const container = document.getElementById('shop-products-container');
    if (!container) return;

    const cards = Array.from(container.querySelectorAll(':scope > div.row > div.product-col'));
    if (cards.length === 0) return;

    shopState.isApplyingDom = true;
    try {
      // 1. Ensure toolbar exists right before #shop-products-container
      const existingBar = document.querySelector(`[${TOOLBAR_ATTR}]`);
      const newBar = buildShopToolbar(classified, () => {
        shopState.lastCardCount = -1;
        renderShopPage(classified);
      });

      if (existingBar && existingBar.parentElement === container.parentElement) {
        existingBar.replaceWith(newBar);
      } else {
        if (existingBar) existingBar.remove();
        container.insertAdjacentElement('beforebegin', newBar);
      }

      // 2. Decorate cards & apply React-safe CSS filtering and flex-order $/oz sorting
      let visibleCount = 0;
      const sortable = [];

      for (let idx = 0; idx < cards.length; idx++) {
        const colEl = cards[idx];
        const cardData = extractCardData(colEl);

        let historyRecord = null;
        if (classified) {
          historyRecord =
            (cardData.productId && classified.productHistoryById.get(cardData.productId)) ||
            (cardData.slug && classified.productHistoryBySlug.get(cardData.slug)) ||
            null;
        }

        const isStarredRoaster = Boolean(
          classified && cardData.vendorKey && classified.starredRoasters.has(cardData.vendorKey)
        );

        injectVariantPricePerOz(cardData);
        injectCardBadges(colEl, cardData, historyRecord, isStarredRoaster);

        // Apply filter rules
        let hide = false;
        if (shopState.filters.hideTried && historyRecord) hide = true;
        if (shopState.filters.hideDisliked && historyRecord && historyRecord.isDisliked) {
          hide = true;
        }
        if (shopState.filters.starredRoastersOnly && !isStarredRoaster) hide = true;
        if (shopState.filters.myStarredOnly && !(historyRecord && historyRecord.isStarred)) {
          hide = true;
        }

        colEl.classList.toggle(HIDDEN_SHOP_CLASS, hide);
        if (!hide) visibleCount += 1;

        sortable.push({
          colEl,
          idx,
          perOz: cardData.bestPerOz,
        });
      }

      // 3. Apply CSS flex order for $/oz sorting without mutating React's child order
      if (shopState.filters.priceSort === 'off') {
        for (const item of sortable) {
          if (item.colEl.style.order !== '') {
            item.colEl.style.order = '';
          }
        }
      } else {
        const dir = shopState.filters.priceSort === 'asc' ? 1 : -1;
        sortable.sort((a, b) => {
          const aValid = typeof a.perOz === 'number';
          const bValid = typeof b.perOz === 'number';
          if (aValid && bValid && a.perOz !== b.perOz) {
            return (a.perOz - b.perOz) * dir;
          }
          if (aValid !== bValid) return aValid ? -1 : 1;
          return a.idx - b.idx;
        });
        for (let rank = 0; rank < sortable.length; rank++) {
          sortable[rank].colEl.style.order = String(rank + 1);
        }
      }

      // 4. Update count summary
      const countEl = newBar.querySelector('[data-btl-shop-count]');
      if (countEl) {
        const anyFilter =
          shopState.filters.hideTried ||
          shopState.filters.hideDisliked ||
          shopState.filters.starredRoastersOnly ||
          shopState.filters.myStarredOnly;
        countEl.textContent = anyFilter
          ? `Showing ${visibleCount} of ${cards.length}`
          : `${cards.length} coffees`;
      }

      shopState.lastCardCount = cards.length;
      shopState.lastClassifiedRef = classified;
    } finally {
      shopState.isApplyingDom = false;
    }
  }

  function syncShop(classified) {
    if (shopState.isApplyingDom) return;
    const container = document.getElementById('shop-products-container');
    if (!container) return;
    const cardsCount = container.querySelectorAll(':scope > div.row > div.product-col').length;
    if (cardsCount === 0) return;

    const hasBar = Boolean(document.querySelector(`[${TOOLBAR_ATTR}]`));
    if (
      hasBar &&
      cardsCount === shopState.lastCardCount &&
      classified === shopState.lastClassifiedRef
    ) {
      return;
    }

    renderShopPage(classified);
  }

  function cleanupShop() {
    shopState.isApplyingDom = true;
    try {
      const bars = document.querySelectorAll(`[${TOOLBAR_ATTR}]`);
      for (const el of bars) el.remove();

      const metas = document.querySelectorAll('.btl-shop-card-meta, .btl-shop-variant-oz');
      for (const el of metas) el.remove();

      const cols = document.querySelectorAll('#shop-products-container .product-col');
      for (const col of cols) {
        col.classList.remove(HIDDEN_SHOP_CLASS);
        col.style.order = '';
      }
    } finally {
      shopState.isApplyingDom = false;
      shopState.lastCardCount = -1;
      shopState.lastClassifiedRef = null;
    }
  }

  root.BottomlessShopModule = {
    syncShop,
    cleanupShop,
    isApplyingDom: () => shopState.isApplyingDom,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
