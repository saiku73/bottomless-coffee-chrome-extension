(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BottomlessStarredLogic = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const ORDER_HREF_RE = /\/order\/([^/?#]+)\/status(?:[/?#]|$)/;
  const PRODUCT_HREF_RE = /\/products\/([^/?#]+)/;
  const BACK_IN_STOCK_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
  const GRAMS_PER_OZ = 28.349523125;

  /**
   * Extracts the Bottomless order ID from an anchor href such as
   * "/order/6af638fb7db1c081de5b6604/status".
   */
  function extractOrderIdFromHref(href) {
    if (typeof href !== 'string') return null;
    const match = href.match(ORDER_HREF_RE);
    return match ? match[1] : null;
  }

  /**
   * Extracts a product slug from an anchor href such as "/products/revel-blend".
   */
  function extractProductSlugFromHref(href) {
    if (typeof href !== 'string') return null;
    const match = href.match(PRODUCT_HREF_RE);
    return match ? match[1] : null;
  }

  /**
   * Normalizes vendor/roaster names for reliable case-insensitive matching.
   */
  function normalizeVendorName(name) {
    if (typeof name !== 'string') return '';
    return name.trim().toLowerCase().replace(/\s+/g, ' ');
  }

  /**
   * Reads a named cookie value from a raw document.cookie string.
   */
  function getCookieValue(cookieString, name) {
    if (typeof cookieString !== 'string' || !name) return null;
    const parts = cookieString.split(';');
    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      if (key === name) {
        const raw = trimmed.slice(eqIdx + 1).trim();
        try {
          return decodeURIComponent(raw);
        } catch (_) {
          return raw;
        }
      }
    }
    return null;
  }

  /**
   * Resolves the Bottomless auth token from localStorage or cookies,
   * matching Bottomless's own RSAA middleware behavior.
   */
  function getAuthToken(storageValue, cookieString) {
    if (typeof storageValue === 'string' && storageValue.trim()) {
      return storageValue.trim();
    }
    const fromCookie = getCookieValue(cookieString, 'bottomless_access_token');
    if (typeof fromCookie === 'string' && fromCookie.trim()) {
      return fromCookie.trim();
    }
    return null;
  }

  /**
   * Extracts the canonical product object from a Bottomless order record.
   */
  function getOrderProduct(order) {
    if (!order || typeof order !== 'object') return null;
    if (order.subproduct_id && order.subproduct_id.product) {
      return order.subproduct_id.product;
    }
    if (order.product_id && typeof order.product_id === 'object') {
      return order.product_id;
    }
    return null;
  }

  /**
   * Returns a numeric timestamp for sorting orders newest-first.
   */
  function getOrderTimestamp(order) {
    if (!order || typeof order !== 'object') return 0;
    const candidate =
      order.date_arrived ||
      order.date_fulfilled ||
      order.updated_at ||
      order.created_at ||
      null;
    if (!candidate) return 0;
    const ts = Date.parse(candidate);
    return Number.isNaN(ts) ? 0 : ts;
  }

  /**
   * Formats an ISO date string as MM/DD/YYYY to match Bottomless's orders UI.
   */
  function formatOrderDate(isoString) {
    if (!isoString) return '';
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return '';
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${mm}/${dd}/${yyyy}`;
  }

  /**
   * Formats a brewing_method slug (e.g. "pour_over") into readable text.
   */
  function formatBrewingMethod(method) {
    if (typeof method !== 'string' || !method.trim()) return '';
    return method
      .trim()
      .split(/[_\s-]+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
      .join(' ');
  }

  /**
   * Formats origin or roast values that may be a string or array of strings.
   */
  function normalizeMetadataValue(val) {
    if (!val) return '';
    if (Array.isArray(val)) {
      return val
        .map((v) => (typeof v === 'string' ? v.trim() : v && v.name ? String(v.name).trim() : ''))
        .filter(Boolean)
        .join(', ');
    }
    if (typeof val === 'object' && val.name) {
      return String(val.name).trim();
    }
    return typeof val === 'string' ? val.trim() : '';
  }

  /**
   * Formats a Bottomless variant size field for display (e.g. 12 -> "12oz", "12oz" -> "12oz").
   */
  function formatVariantSize(variant) {
    if (!variant || variant.size === undefined || variant.size === null) return '';
    if (typeof variant.size === 'number') {
      return `${variant.size}oz`;
    }
    const text = String(variant.size).trim();
    if (!text) return '';
    return /^\d+(\.\d+)?$/.test(text) ? `${text}oz` : text;
  }

  /**
   * Parses a bag size label (e.g. "12 oz", "2 lb", "1.5 lb", "340g", "1 kg") into ounces.
   */
  function parseSizeToOunces(sizeText) {
    if (typeof sizeText === 'number' && sizeText > 0) {
      return sizeText;
    }
    if (typeof sizeText !== 'string') return null;
    const cleaned = sizeText.trim().toLowerCase();
    if (!cleaned) return null;

    const match = cleaned.match(/(\d+(?:\.\d+)?)\s*(oz|ounces?|lbs?|pounds?|kg|kilograms?|g|grams?)?\b/);
    if (!match) return null;

    const value = Number.parseFloat(match[1]);
    if (!Number.isFinite(value) || value <= 0) return null;

    const unit = match[2] || 'oz';
    if (unit.startsWith('lb') || unit.startsWith('pound')) {
      return value * 16;
    }
    if (unit === 'kg' || unit.startsWith('kilogram')) {
      return (value * 1000) / GRAMS_PER_OZ;
    }
    if (unit === 'g' || unit.startsWith('gram')) {
      return value / GRAMS_PER_OZ;
    }
    return value;
  }

  /**
   * Parses a displayed price string (e.g. "$22.06" or "18.50") into dollars.
   */
  function parsePriceDollars(priceText) {
    if (typeof priceText === 'number' && Number.isFinite(priceText) && priceText > 0) {
      return priceText;
    }
    if (typeof priceText !== 'string') return null;
    const match = priceText.replace(/,/g, '').match(/\$?\s*(\d+(?:\.\d+)?)/);
    if (!match) return null;
    const val = Number.parseFloat(match[1]);
    return Number.isFinite(val) && val > 0 ? val : null;
  }

  /**
   * Computes price per ounce from a price string and bag size string.
   */
  function computePricePerOz(priceText, sizeText) {
    const price = parsePriceDollars(priceText);
    const ounces = parseSizeToOunces(sizeText);
    if (!price || !ounces || ounces <= 0) return null;
    const perOz = price / ounces;
    return {
      price,
      ounces,
      perOz,
      formatted: `$${perOz.toFixed(2)}/oz`,
    };
  }

  /**
   * Evaluates whether a Bottomless product is currently available to order,
   * matching Bottomless's catalog & product-page availability rules.
   */
  function evaluateProductAvailability(product, fallbackVariants) {
    const hasProduct = Boolean(product && typeof product === 'object');
    const variants =
      hasProduct && Array.isArray(product.variants)
        ? product.variants
        : Array.isArray(fallbackVariants)
          ? fallbackVariants
          : null;

    if (hasProduct) {
      if (
        typeof product.status === 'string' &&
        product.status.trim() &&
        product.status.trim().toLowerCase() !== 'active'
      ) {
        return {
          status: 'unavailable',
          availableSizes: [],
          reason: `product_${product.status.trim().toLowerCase()}`,
        };
      }

      if (product.hidden === true) {
        return {
          status: 'unavailable',
          availableSizes: [],
          reason: 'product_hidden',
        };
      }

      if (
        product.vendor_id &&
        typeof product.vendor_id === 'object' &&
        typeof product.vendor_id.status === 'string' &&
        product.vendor_id.status.trim() &&
        product.vendor_id.status.trim().toLowerCase() !== 'active'
      ) {
        return {
          status: 'unavailable',
          availableSizes: [],
          reason: 'vendor_inactive',
        };
      }
    }

    if (!variants) {
      return {
        status: 'unknown',
        availableSizes: [],
        reason: 'missing_variants',
      };
    }

    const availableVariants = variants.filter(
      (v) => v && v.available === true && v.hidden !== true
    );

    if (availableVariants.length > 0) {
      const sizes = [];
      for (const v of availableVariants) {
        const formatted = formatVariantSize(v);
        if (formatted && !sizes.includes(formatted)) {
          sizes.push(formatted);
        }
      }
      return {
        status: 'available',
        availableSizes: sizes,
      };
    }

    return {
      status: 'unavailable',
      availableSizes: [],
      reason: 'out_of_stock',
    };
  }

  /**
   * Tracks availability transitions across visits so previously unavailable coffees
   * that flip back to available get highlighted as "Back in stock!".
   */
  function updateAvailabilityHistory(prevHistory, productId, newStatus, nowMs) {
    const history = prevHistory && typeof prevHistory === 'object' ? { ...prevHistory } : {};
    if (!productId || (newStatus !== 'available' && newStatus !== 'unavailable')) {
      return { history, isBackInStock: false };
    }

    const now = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
    const prev = history[productId] || null;
    let backInStockSince = null;

    if (newStatus === 'available') {
      if (prev && prev.lastStatus === 'unavailable') {
        backInStockSince = now;
      } else if (
        prev &&
        typeof prev.backInStockSince === 'number' &&
        now - prev.backInStockSince <= BACK_IN_STOCK_TTL_MS
      ) {
        backInStockSince = prev.backInStockSince;
      }
    }

    history[productId] = {
      lastStatus: newStatus,
      lastCheckedAt: now,
      backInStockSince,
    };

    return {
      history,
      isBackInStock: Boolean(backInStockSince && newStatus === 'available'),
    };
  }

  /**
   * Summarizes availability counts across unique starred coffees.
   */
  function summarizeAvailability(uniqueItems, availabilityMap) {
    const items = Array.isArray(uniqueItems) ? uniqueItems : [];
    const summary = {
      total: items.length,
      available: 0,
      unavailable: 0,
      checking: 0,
      unknown: 0,
      backInStock: 0,
    };

    for (const item of items) {
      const result = availabilityMap ? availabilityMap.get(item.productId) : null;
      if (!result || result.status === 'checking') {
        summary.checking += 1;
      } else if (result.status === 'available') {
        summary.available += 1;
        if (result.isBackInStock) {
          summary.backInStock += 1;
        }
      } else if (result.status === 'unavailable') {
        summary.unavailable += 1;
      } else {
        summary.unknown += 1;
      }
    }

    return summary;
  }

  /**
   * Classifies orders returned by GET /api/orders into normalized items,
   * starred/disliked indexes, product history for /shop, and starred roasters.
   */
  function classifyOrders(orders) {
    const list = Array.isArray(orders) ? orders : [];

    const orderById = new Map();
    const orderItemById = new Map();
    const orderItems = [];
    const starredOrderIds = new Set();
    const dislikedOrderIds = new Set();
    const starredProductIds = new Set();
    const starredRoasters = new Set();
    const rawStarredOrders = [];
    const productHistoryById = new Map();
    const productHistoryBySlug = new Map();

    for (let i = 0; i < list.length; i++) {
      const order = list[i];
      if (!order || !order._id) continue;

      const orderId = String(order._id);
      orderById.set(orderId, order);

      const feedback = order.product_feedback || null;
      const isStarred = Boolean(feedback && feedback.like === true);
      const isDisliked = Boolean(feedback && feedback.dislike === true);
      const product = getOrderProduct(order);
      const productId = product && product._id ? String(product._id) : orderId;
      const slug = (product && product.slug) || '';
      const vendorName = (product && product.vendor_name) || '';
      const vendorKey = normalizeVendorName(vendorName);
      const origin = normalizeMetadataValue(product && product.origin);
      const roast = normalizeMetadataValue(product && product.roast);
      const dateIso = order.date_arrived || order.date_fulfilled || order.created_at || '';
      const timestamp = getOrderTimestamp(order);
      const note =
        typeof (feedback && feedback.content) === 'string'
          ? feedback.content.trim()
          : '';
      const brewingMethod = formatBrewingMethod(feedback && feedback.brewing_method);

      const item = {
        orderId,
        productId,
        slug,
        name: (product && product.name) || 'Coffee',
        vendorName,
        vendorKey,
        origin,
        roast,
        imageSrc: (product && product.small_image_src) || '',
        fallbackVariants: Array.isArray(product && product.variants)
          ? product.variants
          : [],
        dateIso,
        dateLabel: order.date_arrived
          ? 'Delivered on'
          : order.date_fulfilled
            ? 'Shipped on'
            : 'Ordered on',
        dateText: formatOrderDate(dateIso),
        timestamp,
        originalIndex: i,
        isStarred,
        isDisliked,
        note,
        brewingMethod,
        hasNotes: Boolean(note || brewingMethod),
        orderCount: 1,
        allOrderIds: [orderId],
      };

      orderItems.push(item);
      orderItemById.set(orderId, item);

      if (isStarred) {
        starredOrderIds.add(orderId);
        starredProductIds.add(productId);
        if (vendorKey) {
          starredRoasters.add(vendorKey);
        }
        rawStarredOrders.push(item);
      } else if (isDisliked) {
        dislikedOrderIds.add(orderId);
      }

      // Build per-product history map for /shop overlays
      const existingHist = productHistoryById.get(productId);
      if (existingHist) {
        existingHist.orderCount += 1;
        existingHist.allOrderIds.push(orderId);
        if (timestamp > existingHist.latestTimestamp) {
          existingHist.latestTimestamp = timestamp;
          existingHist.latestDateText = item.dateText;
          existingHist.latestOrderId = orderId;
        }
        if (isStarred) existingHist.isStarred = true;
        if (isDisliked) existingHist.isDisliked = true;
        if (!existingHist.note && note) existingHist.note = note;
        if (!existingHist.brewingMethod && brewingMethod) {
          existingHist.brewingMethod = brewingMethod;
        }
        if (!existingHist.slug && slug) {
          existingHist.slug = slug;
          productHistoryBySlug.set(slug, existingHist);
        }
      } else {
        const histRecord = {
          productId,
          slug,
          name: item.name,
          vendorName,
          vendorKey,
          orderCount: 1,
          latestOrderId: orderId,
          latestDateText: item.dateText,
          latestTimestamp: timestamp,
          isStarred,
          isDisliked,
          note,
          brewingMethod,
          allOrderIds: [orderId],
        };
        productHistoryById.set(productId, histRecord);
        if (slug) {
          productHistoryBySlug.set(slug, histRecord);
        }
      }
    }

    // Sort newest first; fall back to API order on tie.
    rawStarredOrders.sort((a, b) => {
      if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp;
      return a.originalIndex - b.originalIndex;
    });

    // Group repeated coffees by productId while preserving newest-first order.
    const groupedMap = new Map();
    const uniqueStarredCoffees = [];

    for (const item of rawStarredOrders) {
      const existing = groupedMap.get(item.productId);
      if (existing) {
        existing.orderCount += 1;
        existing.allOrderIds.push(item.orderId);
        if (!existing.note && item.note) {
          existing.note = item.note;
          existing.hasNotes = true;
        }
        if (!existing.brewingMethod && item.brewingMethod) {
          existing.brewingMethod = item.brewingMethod;
          existing.hasNotes = true;
        }
        if (!existing.slug && item.slug) {
          existing.slug = item.slug;
        }
        if (!existing.origin && item.origin) {
          existing.origin = item.origin;
        }
        if (!existing.roast && item.roast) {
          existing.roast = item.roast;
        }
        if (
          (!existing.fallbackVariants || existing.fallbackVariants.length === 0) &&
          item.fallbackVariants &&
          item.fallbackVariants.length > 0
        ) {
          existing.fallbackVariants = item.fallbackVariants;
        }
      } else {
        const clone = {
          ...item,
          allOrderIds: [...item.allOrderIds],
        };
        groupedMap.set(item.productId, clone);
        uniqueStarredCoffees.push(clone);
      }
    }

    return {
      totalOrders: list.length,
      orderById,
      orderItemById,
      orderItems,
      starredOrderIds,
      dislikedOrderIds,
      starredProductIds,
      starredRoasters,
      productHistoryById,
      productHistoryBySlug,
      starredOrders: rawStarredOrders,
      uniqueStarredCoffees,
      hasDuplicates: rawStarredOrders.length > uniqueStarredCoffees.length,
    };
  }

  /**
   * Checks whether an order item matches the active /orders search & filter criteria.
   */
  function matchesOrderFilter(item, filter, availabilityMap) {
    if (!item) return false;
    const f = filter || {};

    if (f.hasNotesOnly && !item.hasNotes) {
      return false;
    }

    if (f.dislikedOnly && !item.isDisliked) {
      return false;
    }

    if (f.availableOnly) {
      const avail = availabilityMap ? availabilityMap.get(item.productId) : null;
      if (avail) {
        if (avail.status !== 'available') return false;
      } else {
        // Fall back to variants embedded in /api/orders (also lets History cards filter by Available now)
        const evaluated = evaluateProductAvailability(
          { variants: item.fallbackVariants },
          item.fallbackVariants
        );
        if (evaluated.status !== 'available') return false;
      }
    }

    const query = typeof f.query === 'string' ? f.query.trim().toLowerCase() : '';
    if (query) {
      const tokens = query.split(/\s+/).filter(Boolean);
      const haystack = [
        item.name,
        item.vendorName,
        item.origin,
        item.roast,
        item.note,
        item.brewingMethod,
        item.dateText,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      for (const token of tokens) {
        if (!haystack.includes(token)) {
          return false;
        }
      }
    }

    return true;
  }

  /**
   * Sorts starred items, optionally floating Back-in-Stock and Available coffees
   * to the top while preserving newest-first order within each tier.
   */
  function sortStarredItems(items, availabilityMap, floatAvailableFirst) {
    const list = Array.isArray(items) ? [...items] : [];
    if (!floatAvailableFirst) return list;

    function getTier(item) {
      const avail = availabilityMap ? availabilityMap.get(item.productId) : null;
      if (!avail || avail.status === 'checking' || avail.status === 'unknown') {
        return 2;
      }
      if (avail.status === 'available') {
        return avail.isBackInStock ? 0 : 1;
      }
      return 3; // unavailable
    }

    list.sort((a, b) => {
      const tierDiff = getTier(a) - getTier(b);
      if (tierDiff !== 0) return tierDiff;
      if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp;
      return a.originalIndex - b.originalIndex;
    });

    return list;
  }

  /**
   * Computes personal coffee statistics from classified orders.
   */
  function computeCoffeeStats(classified) {
    if (!classified || !Array.isArray(classified.orderItems)) {
      return {
        totalOrders: 0,
        uniqueCoffees: 0,
        starredCoffees: 0,
        dislikedCoffees: 0,
        starRatePct: 0,
        avgDaysBetweenOrders: null,
        topRoasters: [],
        topOrigins: [],
        ordersByYear: [],
      };
    }

    const items = classified.orderItems;
    const uniqueCoffees = classified.productHistoryById.size;
    const starredCoffees = classified.uniqueStarredCoffees.length;
    let dislikedCoffees = 0;
    for (const hist of classified.productHistoryById.values()) {
      if (hist.isDisliked) dislikedCoffees += 1;
    }

    const starRatePct =
      uniqueCoffees > 0 ? Math.round((starredCoffees / uniqueCoffees) * 100) : 0;

    // Average days between deliveries (sorted ascending, excluding missing timestamps)
    const timestamps = items
      .map((it) => it.timestamp)
      .filter((ts) => typeof ts === 'number' && ts > 0)
      .sort((a, b) => a - b);

    let avgDaysBetweenOrders = null;
    if (timestamps.length >= 2) {
      let totalDays = 0;
      let validGaps = 0;
      for (let i = 1; i < timestamps.length; i++) {
        const diffDays = (timestamps[i] - timestamps[i - 1]) / (24 * 60 * 60 * 1000);
        if (diffDays >= 0 && diffDays <= 180) {
          totalDays += diffDays;
          validGaps += 1;
        }
      }
      if (validGaps > 0) {
        avgDaysBetweenOrders = Math.round((totalDays / validGaps) * 10) / 10;
      }
    }

    // Roasters & Origins breakdown + Year counts
    const roasterMap = new Map();
    const originMap = new Map();
    const yearMap = new Map();

    for (const it of items) {
      if (it.vendorName) {
        const key = it.vendorKey || it.vendorName.toLowerCase();
        const rec = roasterMap.get(key) || {
          name: it.vendorName,
          orders: 0,
          starredProducts: new Set(),
        };
        rec.orders += 1;
        if (it.isStarred) rec.starredProducts.add(it.productId);
        roasterMap.set(key, rec);
      }

      if (it.origin) {
        const origins = it.origin
          .split(/[,/&]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        for (const orig of origins) {
          const key = orig.toLowerCase();
          const rec = originMap.get(key) || {
            name: orig,
            orders: 0,
            uniqueProducts: new Set(),
            starredProducts: new Set(),
          };
          rec.orders += 1;
          rec.uniqueProducts.add(it.productId);
          if (it.isStarred) rec.starredProducts.add(it.productId);
          originMap.set(key, rec);
        }
      }

      if (it.timestamp > 0) {
        const yr = String(new Date(it.timestamp).getFullYear());
        yearMap.set(yr, (yearMap.get(yr) || 0) + 1);
      }
    }

    const topRoasters = Array.from(roasterMap.values())
      .map((r) => ({
        name: r.name,
        orders: r.orders,
        starredCount: r.starredProducts.size,
      }))
      .sort((a, b) => b.orders - a.orders || b.starredCount - a.starredCount)
      .slice(0, 5);

    const topOrigins = Array.from(originMap.values())
      .map((o) => {
        const uniqueCount = o.uniqueProducts.size;
        const starredCount = o.starredProducts.size;
        return {
          name: o.name,
          orders: o.orders,
          starredCount,
          starRatePct:
            uniqueCount > 0 ? Math.round((starredCount / uniqueCount) * 100) : 0,
        };
      })
      .sort((a, b) => b.orders - a.orders || b.starredCount - a.starredCount)
      .slice(0, 5);

    const ordersByYear = Array.from(yearMap.entries())
      .map(([year, count]) => ({ year, count }))
      .sort((a, b) => Number(b.year) - Number(a.year));

    return {
      totalOrders: items.length,
      uniqueCoffees,
      starredCoffees,
      dislikedCoffees,
      starRatePct,
      avgDaysBetweenOrders,
      topRoasters,
      topOrigins,
      ordersByYear,
    };
  }

  /**
   * Escapes a single CSV field per RFC 4180.
   */
  function escapeCsvField(value) {
    const str = value === null || value === undefined ? '' : String(value);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  /**
   * Exports all normalized orders as a UTF-8 CSV string.
   */
  function exportOrdersToCsv(orderItems) {
    const items = Array.isArray(orderItems) ? [...orderItems] : [];
    items.sort((a, b) => b.timestamp - a.timestamp || a.originalIndex - b.originalIndex);

    const headers = [
      'Date',
      'Roaster',
      'Coffee',
      'Origin',
      'Roast',
      'Feedback',
      'Brew Method',
      'Tasting Notes',
      'Order URL',
      'Shop URL',
    ];

    const lines = [headers.map(escapeCsvField).join(',')];

    for (const item of items) {
      const feedbackLabel = item.isStarred
        ? 'Starred'
        : item.isDisliked
          ? 'Disliked'
          : '';
      const orderUrl = `https://www.bottomless.com/order/${item.orderId}/status`;
      const shopUrl = item.slug
        ? `https://www.bottomless.com/products/${item.slug}`
        : '';

      const row = [
        item.dateText || '',
        item.vendorName || '',
        item.name || '',
        item.origin || '',
        item.roast || '',
        feedbackLabel,
        item.brewingMethod || '',
        item.note || '',
        orderUrl,
        shopUrl,
      ];
      lines.push(row.map(escapeCsvField).join(','));
    }

    return lines.join('\r\n');
  }

  /**
   * Exports orders as a clean Markdown coffee tasting journal.
   */
  function exportOrdersToMarkdown(classified) {
    const items =
      classified && Array.isArray(classified.orderItems)
        ? [...classified.orderItems]
        : [];
    items.sort((a, b) => b.timestamp - a.timestamp || a.originalIndex - b.originalIndex);

    const uniqueStarred =
      classified && Array.isArray(classified.uniqueStarredCoffees)
        ? classified.uniqueStarredCoffees
        : [];

    const today = new Date().toISOString().slice(0, 10);
    const lines = [
      '# Bottomless Coffee Journal',
      '',
      `_Exported on ${today} · ${items.length} orders · ${uniqueStarred.length} starred coffees_`,
      '',
    ];

    if (uniqueStarred.length > 0) {
      lines.push('## Starred Coffees', '');
      for (const coffee of uniqueStarred) {
        const meta = [coffee.origin, coffee.roast].filter(Boolean).join(' · ');
        const repeats = coffee.orderCount > 1 ? ` _(Ordered ${coffee.orderCount}×)_` : '';
        const title = coffee.vendorName
          ? `**${coffee.vendorName}** — ${coffee.name}`
          : `**${coffee.name}**`;
        lines.push(`- ♥ ${title}${repeats}${meta ? ` — ${meta}` : ''} (${coffee.dateText || 'N/A'})`);
        if (coffee.brewingMethod || coffee.note) {
          const noteLine = [
            coffee.brewingMethod ? `**${coffee.brewingMethod}:**` : '',
            coffee.note || '',
          ]
            .filter(Boolean)
            .join(' ');
          lines.push(`  - ${noteLine}`);
        }
      }
      lines.push('');
    }

    lines.push('## Order History', '');
    lines.push('| Date | Roaster | Coffee | Origin | Roast | Feedback | Notes |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');

    const escPipe = (s) =>
      String(s || '')
        .replace(/\|/g, '\\|')
        .replace(/\r?\n/g, ' ');

    for (const item of items) {
      const fb = item.isStarred ? '♥ Starred' : item.isDisliked ? '⊘ Disliked' : '';
      const noteCombined = [item.brewingMethod, item.note].filter(Boolean).join(': ');
      lines.push(
        `| ${escPipe(item.dateText)} | ${escPipe(item.vendorName)} | ${escPipe(item.name)} | ${escPipe(item.origin)} | ${escPipe(item.roast)} | ${fb} | ${escPipe(noteCombined)} |`
      );
    }

    return lines.join('\n');
  }

  return {
    extractOrderIdFromHref,
    extractProductSlugFromHref,
    normalizeVendorName,
    getCookieValue,
    getAuthToken,
    getOrderProduct,
    getOrderTimestamp,
    formatOrderDate,
    formatBrewingMethod,
    formatVariantSize,
    parseSizeToOunces,
    parsePriceDollars,
    computePricePerOz,
    evaluateProductAvailability,
    updateAvailabilityHistory,
    summarizeAvailability,
    classifyOrders,
    matchesOrderFilter,
    sortStarredItems,
    computeCoffeeStats,
    escapeCsvField,
    exportOrdersToCsv,
    exportOrdersToMarkdown,
  };
});
