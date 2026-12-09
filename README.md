# Bottomless Coffee Companion

> **Unofficial Chrome extension** for [Bottomless](https://www.bottomless.com) (not affiliated with or endorsed by Bottomless).

Upgrades [`bottomless.com/orders`](https://www.bottomless.com/orders) and [`bottomless.com/shop`](https://www.bottomless.com/shop) with a dedicated **Starred** section, live async availability checks, direct Shop buttons, instant search & filtering, expandable brew notes, personal coffee stats, tasting journal exports, and past-order + \$/oz overlays while browsing the Shop.

## Features

### On `/orders`
- **Dedicated `Starred` section at the top**: Automatically groups your loved (hearted) coffees above **History**, styled to match Bottomless's native Bootstrap 4 + Figtree layout.
- **Instant Search & Filter Bar**: Live multi-word search across coffee name, roaster, origin, roast level, and your tasting/dial-in notes, plus one-click pills for **Available now**, **Has notes**, and **Disliked**.
- **Async Live Availability & Direct `Shop` Button**:
  - Renders the **Starred** section immediately with zero blocking delay, then checks live stock asynchronously in the background.
  - **Available** coffees get an active **`Shop →`** button linking directly to `/products/<slug>` (hover for available bag sizes).
  - **Unavailable** coffees get a greyed-out **`Shop`** button with a red `!` badge in the top-right corner that displays **"Unavailable"** on hover (and toggles a tap-friendly tooltip on mobile/touch browsers).
- **Float Available First**: Automatically floats **Back in stock!** and **Available** coffees to the top of Starred (toggleable via **Available first**).
- **"Back in Stock!" Highlighting**: Remembers each starred coffee's last-seen status in `localStorage` and highlights coffees that flip from `Unavailable` → `Available`.
- **Unique vs. All Orders & Hide/Show**: Toggle between **Unique** (groups repeated deliveries with an `Ordered N×` badge) and **All orders**, or collapse the Starred section.
- **Expandable Brew Notes / Dial-In Recipes**: Click **Read note** on any starred or history card to read your full multi-line grinder settings and pour-over recipe inline without leaving `/orders`.
- **Export Coffee Tasting Journal (CSV & Markdown)**: One-click export of all your orders, dates, roasters, origins, roast levels, feedback, brew methods, and tasting notes.
- **Personal Coffee Stats (Collapsible)**: View total bags, unique coffees, star rate, average cadence between deliveries, clickable **Top Roasters** and **Top Origins** (click any row to filter!), and a **Bags by Year** chart.

### On `/shop`
- **Past-Order & Feedback Overlays**: Every coffee card on `/shop` automatically shows whether you've tried it before (**`Ordered N×` / `Tried before`**), **`♥ Starred`** it, or **`⊘ Disliked`** it—plus your saved tasting note snippet right on the card.
- **Smart Shop Filters**: Toggle **Hide tried**, **Hide disliked**, **Starred roasters** (discover new lots from roasters whose coffees you've starred), or **♥ My starred**.
- **Normalized Price per Ounce (\$/oz)**: Calculates member **\$/oz** across `8 oz`, `10 oz`, `12 oz`, `1 lb`, `2 lb`, `5 lb`, and metric bags right from the displayed prices, with one-click **\$/oz Low → High** and **High → Low** sorting.

## How It Works

### 1. Single-Request Order Data Fetching
Bottomless loads order history from `GET https://app.bottomless.com/api/orders` (and active orders from `/api/orders/in-transition`), and already attaches each order's `product_feedback` (`like`, `dislike`, `brewing_method`, `content`) plus product metadata (`slug`, `origin`, `roast`, `variants`) on that single payload. The extension fetches it once using your existing browser session (`credentials: "include"`, plus `bottomless_access_token` if present).

### 2. Non-Blocking Async Availability Checks
To keep `/orders` fast, the **Starred** section renders immediately and then runs a concurrency-limited worker pool (max `4` concurrent requests, deduplicated to one request per unique coffee) against `GET https://app.bottomless.com/api/products/<slug>?withDraft=true&withHidden=true`. Each coffee is evaluated using Bottomless's own rules (`status === "active"`, not hidden, active vendor, and at least one non-hidden variant with `available === true`), falling back to embedded `/api/orders` variants if needed. As each check resolves, only that card's `Shop` button and header summary pill update in place, and availability transitions are stored in `localStorage` to detect **Back in stock!** coffees.

### 3. React-Safe DOM & CSS-Only Filtering/Sorting
Bottomless is a React SPA; moving or removing React-managed DOM nodes causes reconciliation crashes (`NotFoundError: removeChild`). Throughout both `/orders` and `/shop`:
- Extension UI (toolbars, stats panel, Starred section) is inserted as standalone sibling elements.
- Filtering hides React's cards (and empty year groups) purely via CSS classes (`display: none !important`).
- Sorting (floating available starred coffees first, and sorting 575+ `/shop` cards by **\$/oz**) uses CSS flexbox `order` without ever moving a React DOM node.
- Clicking a Starred card delegates to the hidden original React link so React Router handles SPA transitions natively.

## Privacy & Security

- **100% read-only**: Only makes `GET` requests to Bottomless's own endpoints (`/api/orders`, `/api/orders/in-transition`, `/api/products/<slug>`). Never modifies orders, queues, or ratings.
- **No external servers or tracking**: Everything runs locally in your browser; preferences and back-in-stock history live only in your browser's `localStorage`.
- **Minimal permissions**: Manifest V3 content scripts scoped exclusively to `https://www.bottomless.com/*` with zero extra Chrome API permissions.

## Installation & Updating (Chrome, Brave, Edge, Arc, Vivaldi)

### First-time Install
1. Download this repository (click **Code → Download ZIP** and extract it, or run `git clone https://github.com/saiku73/bottomless-coffee-chrome-extension.git`).
2. Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`).
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the folder containing `manifest.json`.
5. Open or refresh [`https://www.bottomless.com/orders`](https://www.bottomless.com/orders) or [`https://www.bottomless.com/shop`](https://www.bottomless.com/shop).

### Updating After Pulling New Changes
1. Open `chrome://extensions`.
2. Find **Bottomless Coffee Companion** (formerly *Bottomless Starred Coffees*) and click the **Reload** circular arrow icon (`↻`) on its card.
3. Refresh your open `bottomless.com/orders` or `bottomless.com/shop` tab.

## Project Structure

```text
├── manifest.json             # Chrome Manifest V3 configuration (v2.0.0)
├── src/
│   ├── orders-logic.js       # Pure parsing, filtering, availability, stats, $/oz & export logic
│   ├── shop-module.js        # /shop overlays, roaster filters, and $/oz sorting
│   ├── content.js            # SPA router observer and /orders UI
│   └── styles.css            # Responsive styles matching Bottomless's Bootstrap 4 + Figtree UI
├── icons/
│   ├── icon16.png
│   ├── icon48.png
│   └── icon128.png
└── tests/
    └── orders-logic.test.js  # Unit tests (Node.js built-in test runner)
```

## Development & Testing

No build step or external dependencies are required. Run the unit tests with Node.js (v18+):

```bash
node --test tests/orders-logic.test.js
```

## License

[MIT](LICENSE)
