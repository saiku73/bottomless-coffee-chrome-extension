const test = require('node:test');
const assert = require('node:assert/strict');
const Logic = require('../src/orders-logic.js');

test('extractOrderIdFromHref and extractProductSlugFromHref parse Bottomless URLs', () => {
  assert.equal(
    Logic.extractOrderIdFromHref('/order/6af638fb7db1c081de5b6604/status'),
    '6af638fb7db1c081de5b6604'
  );
  assert.equal(
    Logic.extractOrderIdFromHref(
      'https://www.bottomless.com/order/6a14c922cc4150a9f27e87ad/status?ref=orders'
    ),
    '6a14c922cc4150a9f27e87ad'
  );
  assert.equal(Logic.extractOrderIdFromHref('/products/peru'), null);
  assert.equal(Logic.extractOrderIdFromHref(null), null);

  assert.equal(Logic.extractProductSlugFromHref('/products/revel-blend'), 'revel-blend');
  assert.equal(
    Logic.extractProductSlugFromHref('/products/pedro-garcia-gesha?back=/orders'),
    'pedro-garcia-gesha'
  );
  assert.equal(Logic.extractProductSlugFromHref('/orders'), null);
});

test('getAuthToken prefers localStorage and falls back to cookie', () => {
  assert.equal(
    Logic.getAuthToken('token-from-ls', 'bottomless_access_token=token-from-cookie'),
    'token-from-ls'
  );
  assert.equal(
    Logic.getAuthToken('', 'foo=bar; bottomless_access_token=abc%20123; baz=1'),
    'abc 123'
  );
  assert.equal(Logic.getAuthToken(null, 'other=val'), null);
});

test('classifyOrders indexes starred/disliked orders, product history, and starred roasters', () => {
  const sampleOrders = [
    {
      _id: 'ord-1',
      date_arrived: '2026-11-23T14:00:00.000Z',
      subproduct_id: {
        product: {
          _id: 'prod-unstarred',
          slug: 'sun-bear-peru',
          name: 'Peru',
          vendor_name: 'Sun Bear',
          origin: 'Peru',
          roast: 'Medium',
          small_image_src: 'https://example.com/peru.png',
          variants: [{ _id: 'v1', size: '12oz', available: true }],
        },
      },
    },
    {
      _id: 'ord-2',
      date_arrived: '2026-05-29T14:25:00.000Z',
      subproduct_id: {
        product: {
          _id: 'prod-gesha',
          slug: 'pedro-garcia-gesha',
          name: 'Pedro Garcia Gesha',
          vendor_name: "Blanchard's Coffee",
          origin: 'Colombia',
          roast: 'Light',
          small_image_src: 'https://example.com/gesha.png',
          variants: [{ _id: 'v2', size: '12oz', available: false }],
        },
      },
      product_feedback: {
        like: true,
        dislike: false,
        brewing_method: 'pour_over',
        content: '24g into 380ml v60. Delicious!',
      },
    },
    {
      _id: 'ord-3',
      date_arrived: '2026-08-12T12:00:00.000Z',
      subproduct_id: {
        product: {
          _id: 'prod-gesha',
          slug: 'pedro-garcia-gesha',
          name: 'Pedro Garcia Gesha',
          vendor_name: "Blanchard's Coffee",
          origin: 'Colombia',
          roast: 'Light',
          small_image_src: 'https://example.com/gesha.png',
          variants: [{ _id: 'v2', size: '12oz', available: false }],
        },
      },
      product_feedback: {
        like: true,
        dislike: false,
        brewing_method: 'pour_over',
        content: '24g into 380ml v60. Delicious!',
      },
    },
    {
      _id: 'ord-4',
      date_arrived: '2026-04-01T12:00:00.000Z',
      subproduct_id: {
        product: {
          _id: 'prod-disliked',
          slug: 'dark-roast-blend',
          name: 'Dark Roast Blend',
          vendor_name: 'Roaster X',
          origin: 'Brazil',
          roast: 'Dark',
        },
      },
      product_feedback: {
        like: false,
        dislike: true,
      },
    },
  ];

  const result = Logic.classifyOrders(sampleOrders);

  assert.equal(result.totalOrders, 4);
  assert.equal(result.starredOrderIds.size, 2);
  assert.equal(result.dislikedOrderIds.size, 1);
  assert.equal(result.starredRoasters.has("blanchard's coffee"), true);
  assert.equal(result.starredRoasters.has('sun bear'), false);

  // Product history map for /shop overlays
  const geshaHist = result.productHistoryById.get('prod-gesha');
  assert.equal(geshaHist.orderCount, 2);
  assert.equal(geshaHist.isStarred, true);
  assert.equal(geshaHist.latestOrderId, 'ord-3');
  assert.equal(result.productHistoryBySlug.get('pedro-garcia-gesha'), geshaHist);

  // Grouped unique coffees
  assert.equal(result.uniqueStarredCoffees.length, 1);
  assert.equal(result.uniqueStarredCoffees[0].orderId, 'ord-3');
  assert.equal(result.uniqueStarredCoffees[0].orderCount, 2);
  assert.equal(result.uniqueStarredCoffees[0].origin, 'Colombia');
  assert.equal(result.uniqueStarredCoffees[0].brewingMethod, 'Pour Over');
});

test('evaluateProductAvailability detects available sizes, out-of-stock, hidden, and inactive products', () => {
  const available = Logic.evaluateProductAvailability({
    status: 'active',
    hidden: false,
    vendor_id: { status: 'active' },
    variants: [
      { _id: 'v1', size: 12, available: true, hidden: false },
      { _id: 'v2', size: '32oz', available: true, hidden: false },
      { _id: 'v3', size: 80, available: true, hidden: true },
      { _id: 'v4', size: 16, available: false, hidden: false },
    ],
  });
  assert.equal(available.status, 'available');
  assert.deepEqual(available.availableSizes, ['12oz', '32oz']);

  const soldOut = Logic.evaluateProductAvailability({
    status: 'active',
    variants: [{ _id: 'v1', size: '12oz', available: false }],
  });
  assert.equal(soldOut.status, 'unavailable');

  const archived = Logic.evaluateProductAvailability({
    status: 'archived',
    variants: [{ _id: 'v1', size: '12oz', available: true }],
  });
  assert.equal(archived.status, 'unavailable');
  assert.equal(archived.reason, 'product_archived');

  const inactiveVendor = Logic.evaluateProductAvailability({
    status: 'active',
    vendor_id: { status: 'inactive' },
    variants: [{ _id: 'v1', size: '12oz', available: true }],
  });
  assert.equal(inactiveVendor.status, 'unavailable');
  assert.equal(inactiveVendor.reason, 'vendor_inactive');

  const unknown = Logic.evaluateProductAvailability(null, null);
  assert.equal(unknown.status, 'unknown');
});

test('updateAvailabilityHistory detects Back in Stock transitions and expires after TTL', () => {
  const day = 24 * 60 * 60 * 1000;
  const t0 = 1_700_000_000_000;

  // First visit: unavailable
  const step1 = Logic.updateAvailabilityHistory({}, 'p1', 'unavailable', t0);
  assert.equal(step1.isBackInStock, false);

  // Second visit: flips to available -> Back in Stock!
  const step2 = Logic.updateAvailabilityHistory(step1.history, 'p1', 'available', t0 + day);
  assert.equal(step2.isBackInStock, true);

  // Third visit 3 days later: still highlighted as Back in Stock
  const step3 = Logic.updateAvailabilityHistory(step2.history, 'p1', 'available', t0 + 4 * day);
  assert.equal(step3.isBackInStock, true);

  // Visit 20 days later (past 14-day TTL): no longer flagged Back in Stock
  const step4 = Logic.updateAvailabilityHistory(step3.history, 'p1', 'available', t0 + 20 * day);
  assert.equal(step4.isBackInStock, false);

  // Flips back to unavailable: clears Back in Stock
  const step5 = Logic.updateAvailabilityHistory(step3.history, 'p1', 'unavailable', t0 + 5 * day);
  assert.equal(step5.isBackInStock, false);
});

test('sortStarredItems floats Back-in-Stock and Available coffees to the top', () => {
  const items = [
    { orderId: 'o1', productId: 'p-unavail-new', timestamp: 300, originalIndex: 0 },
    { orderId: 'o2', productId: 'p-avail', timestamp: 200, originalIndex: 1 },
    { orderId: 'o3', productId: 'p-bis', timestamp: 100, originalIndex: 2 },
    { orderId: 'o4', productId: 'p-checking', timestamp: 250, originalIndex: 3 },
  ];
  const availMap = new Map([
    ['p-unavail-new', { status: 'unavailable' }],
    ['p-avail', { status: 'available', isBackInStock: false }],
    ['p-bis', { status: 'available', isBackInStock: true }],
  ]);

  const sorted = Logic.sortStarredItems(items, availMap, true);
  assert.deepEqual(
    sorted.map((i) => i.productId),
    ['p-bis', 'p-avail', 'p-checking', 'p-unavail-new']
  );

  // Disabled float preserves input order
  const unsorted = Logic.sortStarredItems(items, availMap, false);
  assert.deepEqual(
    unsorted.map((i) => i.productId),
    ['p-unavail-new', 'p-avail', 'p-bis', 'p-checking']
  );
});

test('matchesOrderFilter supports multi-token search across metadata/notes and boolean pills', () => {
  const item = {
    orderId: 'o1',
    productId: 'p1',
    name: 'Pedro Garcia Gesha',
    vendorName: "Blanchard's Coffee",
    origin: 'Colombia',
    roast: 'Light',
    note: '24g into 380ml in v60',
    brewingMethod: 'Pour Over',
    hasNotes: true,
    isDisliked: false,
    dateText: '05/29/2026',
    fallbackVariants: [{ available: true }],
  };

  assert.equal(
    Logic.matchesOrderFilter(item, { query: 'colombia v60' }, new Map()),
    true
  );
  assert.equal(
    Logic.matchesOrderFilter(item, { query: 'ethiopia' }, new Map()),
    false
  );
  assert.equal(
    Logic.matchesOrderFilter(item, { hasNotesOnly: true }, new Map()),
    true
  );
  assert.equal(
    Logic.matchesOrderFilter(item, { dislikedOnly: true }, new Map()),
    false
  );
  assert.equal(
    Logic.matchesOrderFilter(
      item,
      { availableOnly: true },
      new Map([['p1', { status: 'unavailable' }]])
    ),
    false
  );
  assert.equal(
    Logic.matchesOrderFilter(
      item,
      { availableOnly: true },
      new Map([['p1', { status: 'available' }]])
    ),
    true
  );
});

test('parseSizeToOunces and computePricePerOz normalize oz, lb, g, and kg', () => {
  assert.equal(Logic.parseSizeToOunces('12 oz'), 12);
  assert.equal(Logic.parseSizeToOunces('2 lb'), 32);
  assert.equal(Logic.parseSizeToOunces('1.5 lb'), 24);
  assert.ok(Math.abs(Logic.parseSizeToOunces('340g') - 11.993) < 0.01);
  assert.ok(Math.abs(Logic.parseSizeToOunces('1 kg') - 35.274) < 0.01);

  const calc12 = Logic.computePricePerOz('$22.06', '12 oz');
  assert.equal(calc12.formatted, '$1.84/oz');

  const calc2lb = Logic.computePricePerOz('$44.78', '2 lb');
  assert.equal(calc2lb.formatted, '$1.40/oz');

  assert.equal(Logic.computePricePerOz('free', '12 oz'), null);
});

test('computeCoffeeStats aggregates roasters, origins, cadence, and yearly totals', () => {
  const classified = Logic.classifyOrders([
    {
      _id: 'o1',
      date_arrived: '2026-01-01T12:00:00.000Z',
      subproduct_id: {
        product: { _id: 'p1', name: 'A', vendor_name: 'Stamp Act', origin: 'Ethiopia' },
      },
      product_feedback: { like: true },
    },
    {
      _id: 'o2',
      date_arrived: '2026-01-21T12:00:00.000Z',
      subproduct_id: {
        product: { _id: 'p2', name: 'B', vendor_name: 'Stamp Act', origin: 'Ethiopia' },
      },
    },
    {
      _id: 'o3',
      date_arrived: '2025-12-12T12:00:00.000Z',
      subproduct_id: {
        product: { _id: 'p3', name: 'C', vendor_name: 'Revel', origin: 'Kenya' },
      },
    },
  ]);

  const stats = Logic.computeCoffeeStats(classified);
  assert.equal(stats.totalOrders, 3);
  assert.equal(stats.uniqueCoffees, 3);
  assert.equal(stats.starredCoffees, 1);
  assert.equal(stats.starRatePct, 33);
  assert.equal(stats.avgDaysBetweenOrders, 20);
  assert.equal(stats.topRoasters[0].name, 'Stamp Act');
  assert.equal(stats.topRoasters[0].orders, 2);
  assert.equal(stats.topRoasters[0].starredCount, 1);
  assert.equal(stats.topOrigins[0].name, 'Ethiopia');
  assert.equal(stats.topOrigins[0].starRatePct, 50);
  assert.deepEqual(stats.ordersByYear, [
    { year: '2026', count: 2 },
    { year: '2025', count: 1 },
  ]);
});

test('exportOrdersToCsv and exportOrdersToMarkdown safely format notes and quotes', () => {
  const classified = Logic.classifyOrders([
    {
      _id: 'ord-1',
      date_arrived: '2026-05-29T14:25:00.000Z',
      subproduct_id: {
        product: {
          _id: 'p1',
          slug: 'pedro-gesha',
          name: 'Pedro "Special" Gesha',
          vendor_name: "Blanchard's, LLC",
          origin: 'Colombia',
          roast: 'Light',
        },
      },
      product_feedback: {
        like: true,
        brewing_method: 'pour_over',
        content: 'Line 1\nLine 2 | 24g',
      },
    },
  ]);

  const csv = Logic.exportOrdersToCsv(classified.orderItems);
  assert.ok(csv.startsWith('Date,Roaster,Coffee,Origin,Roast,Feedback,Brew Method,Tasting Notes,Order URL,Shop URL'));
  assert.ok(csv.includes('"Blanchard\'s, LLC"'));
  assert.ok(csv.includes('"Pedro ""Special"" Gesha"'));
  assert.ok(csv.includes('"Line 1\nLine 2 | 24g"'));

  const md = Logic.exportOrdersToMarkdown(classified);
  assert.ok(md.includes('# Bottomless Coffee Journal'));
  assert.ok(md.includes('## Starred Coffees'));
  assert.ok(md.includes('Line 1 Line 2 \\| 24g'));
});
