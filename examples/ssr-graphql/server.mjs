// Nimbi demowinkel — een complete voorbeeldwebshop op de Nimbi Storefront GraphQL API
// (POST /api/store/<slug>/graphql). Geen API-sleutel nodig: de Storefront API is openbaar.
// Een ingelogde klant krijgt een token van customerLogin; dat bewaren we in een httpOnly-cookie
// en sturen we mee als "Authorization: Bearer". De winkelwagen leeft in Nimbi (cart-id in een cookie).
//
// Server-side rendering zonder dependencies (Node 20+). Starten: node server.mjs (zie README.md).

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { t, LANGS, LANG_LABEL, LOCALE } from './i18n.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENV = process.env;
const PORT = Number(ENV.PORT || 3095);
const HOST = ENV.HOST || '127.0.0.1';
const BASE = (ENV.BASE_PATH ?? '').replace(/\/$/, '');
const SLUG = ENV.SHOP_SLUG || 'nimbi-mode';
const API = (ENV.NIMBI_API_BASE || 'https://dev.nimbi.world').replace(/\/$/, '');
const GQL_URL = `${API}/api/store/${SLUG}/graphql`;
const ORIGIN = (ENV.PUBLIC_ORIGIN || `http://127.0.0.1:${PORT}`).replace(/\/$/, '');
// CMS-bestanden (/api/files/…) staan op de Nimbi-API; de browser haalt ze daar op (NIMBI_API_BASE is vaak alleen intern bereikbaar).
const FILES_ORIGIN = (ENV.PUBLIC_API_ORIGIN || API).replace(/\/$/, '');
const DOCS = `${FILES_ORIGIN}/api/store/${SLUG}/graphql`;
const SHOP_NAME = ENV.SHOP_NAME || 'Nimbi Demowinkel';
const PAGE_SIZE = 24;
const COOKIE = { cart: 'ndw_cart', tok: 'ndw_tok', lang: 'ndw_lang', flash: 'ndw_flash' };

// ---------------------------------------------------------------- GraphQL

class ShopError extends Error { constructor(status, message) { super(message); this.status = status; } }

/** Eén aanroep naar de Storefront API. rq.log verzamelt de queries voor het GraphQL-paneel. */
async function gql(rq, label, query, variables = {}, { auth = true } = {}) {
  const t0 = performance.now();
  const headers = { 'content-type': 'application/json', 'x-forwarded-for': rq?.ip || '127.0.0.1', 'user-agent': 'nimbi-demowinkel' };
  if (auth && rq?.token) headers.authorization = `Bearer ${rq.token}`;
  let res; let body;
  try {
    res = await fetch(GQL_URL, { method: 'POST', headers, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(20000) });
    body = await res.json().catch(() => ({}));
  } catch (e) {
    rq?.log.push({ label, query, variables, ms: Math.round(performance.now() - t0), error: e.message });
    throw new ShopError(502, 'unavailable');
  }
  const ms = Math.round(performance.now() - t0);
  const first = body.errors?.[0];
  rq?.log.push({ label, query, variables, ms, error: first?.message || (res.ok ? null : `HTTP ${res.status}`) });
  if (first?.extensions?.code === 'RATE_LIMITED') throw new ShopError(429, 'rate');
  if (!body.data) throw new ShopError(res.status === 404 ? 404 : 502, first?.message || `HTTP ${res.status}`);
  return body.data;
}

const CARD = 'ref title brand image sizes inStock price priceMax listPrice salePct merchant { name } rating { average count } badges';
// CMS (Webshop > CMS): statische blokken, SEO-kop per pad en pagina's (informatie, blog, landing, deal, merk).
const BLOCK = 'identifier title bodyHtml placement position';
const SEO = 'title description canonical robots image ogType jsonLd status';
const DEAL = 'deal { badge countdown voucherCode terms active secondsLeft secondsToStart }';
const PAGE = `kind slug title excerpt bodyHtml image seoTitle seoDescription publishedAt url brand logo startsAt endsAt productsTitle
    sections { id type settings } ${DEAL}`;
const PAGE_PRODUCTS = `products(first: $first, offset: $offset, sort: $sort, language: $language) { totalCount offset nodes { ${CARD} } }`;

const Q = {
  shell: `query Shell {
  shop { name currency returnDays supportEmail open terms { termsUrl requireAccept } payments { available test } shipping { countries eu world } newsletter { enabled title text consentText } }
  pages { menu { kind slug title url } footer { kind slug title url } blog { slug title excerpt image publishedAt url }
    deals { slug title excerpt image url endsAt } brands { slug title url brand logo } }
  announcement: blocks(placement: "announcement") { ${BLOCK} }
  headerBlocks: blocks(placement: "header") { ${BLOCK} }
  footerBlocks: blocks(placement: "footer") { ${BLOCK} }
  categories { name path count children { name path count } }
  collections { handle title description image }
  facets { products brands { value products } merchants { name slug } }
  bundles { ref handle title description image price items { title quantity } }
  countries { countries restOfWorld }
}`,
  header: `query Header($cart: ID!, $withCart: Boolean!, $withCustomer: Boolean!) {
  cart(id: $cart) @include(if: $withCart) { itemCount }
  customer @include(if: $withCustomer) { firstName email }
}`,
  products: `query Products($search: String, $brands: [String!], $categories: [String!], $categoryPrefix: String, $merchants: [String!], $sizes: [String!], $colors: [String!],
  $minPrice: Float, $maxPrice: Float, $sale: Boolean, $inStock: Boolean, $sort: String, $first: Int, $offset: Int, $language: String, $withFacets: Boolean,
  $blockBrand: String, $blockCategory: String, $brandName: String, $withBrandPage: Boolean = false, $seoPath: String! = "/", $withSeo: Boolean = false) {
  blocks(placement: "category_top", brand: $blockBrand, category: $blockCategory) { ${BLOCK} }
  brandPage(brand: $brandName) @include(if: $withBrandPage) { ${PAGE} }
  seo(path: $seoPath) @include(if: $withSeo) { ${SEO} }
  products(search: $search, brands: $brands, categories: $categories, categoryPrefix: $categoryPrefix, merchants: $merchants, sizes: $sizes, colors: $colors,
    minPrice: $minPrice, maxPrice: $maxPrice, sale: $sale, inStock: $inStock, sort: $sort, first: $first, offset: $offset, language: $language, withFacets: $withFacets) {
    totalCount offset correctedQuery redirect banner
    nodes { ${CARD} }
    facets { key label type min max count values { value label count } }
  }
}`,
  product: `query Product($ref: ID!, $language: String, $seoPath: String!) {
  seo(path: $seoPath) { ${SEO} }
  product(ref: $ref, language: $language) {
    ref title brand category description images attributes
    merchant { name slug shippingCost freeShippingFrom shippingDays }
    variants { skuRef size color price listPrice inStock stock }
  }
  reviews(ref: $ref) { average count distribution reviews { id rating title body name verified reply createdAt } }
  recommendations(ref: $ref) { similar { ${CARD} } boughtTogether { ref title brand image price } }
}`,
  collection: `query Collection($handle: String!, $sort: String, $first: Int, $offset: Int) {
  collection(handle: $handle, sort: $sort, first: $first, offset: $offset) { collection { title description image } totalCount offset nodes { ${CARD} } }
}`,
  suggest: `query Suggest($q: String!) { suggest(query: $q) { queries brands categories correctedQuery totalCount products { ref title brand image price } } }`,
  cart: `query Cart($id: ID!, $placement: String = "cart") {
  blocks(placement: $placement) { ${BLOCK} }
  cart(id: $id) {
    id itemCount checkedOut country
    lines { ref skuRef quantity }
    voucher { code ok reason discount automatic description freeShipping rejected { code reason } }
    unavailable { ref skuRef reason }
    quote { subtotal discount shipping vat total giftApplied amountDue giftCards
      parts { merchant { name } subtotal discount shipping shippingName shippingDays total
        lines { ref skuRef title size brand price listPrice quantity total priceRule bundle } } }
  }
}`,
  cartLines: `query CartLines($id: ID!) { cart(id: $id) { id checkedOut lines { ref skuRef quantity } } }`,
  cartCreate: `mutation CartCreate($input: CartInput!) { cartCreate(input: $input) { cart { id itemCount } userErrors { code field message } } }`,
  cartUpdate: `mutation CartUpdate($id: ID!, $input: CartInput!) { cartUpdate(id: $id, input: $input) { cart { id itemCount voucher { code ok reason } } userErrors { code field message } } }`,
  checkoutStart: `mutation CheckoutStart($cartId: ID!, $input: CheckoutInput!) { checkoutStart(cartId: $cartId, input: $input) { checkoutId paymentUrl test paid userErrors { code field message } } }`,
  checkout: `query Checkout($id: ID!) { checkout(id: $id) { status paymentStatus orderNumber total email } }`,
  customer: `query Customer { customer { id email firstName lastName phone addresses marketingOptIn } customerOrders { number placedAt total status fulfillmentStatus } }`,
  order: `query Order($number: String!, $email: String) {
  order(number: $number, email: $email) {
    number status paymentStatus fulfillmentStatus placedAt total subtotal shipping discount vat
    items { title quantity price total }
    shipments { number merchant status carrier trackingCode trackingUrl shippedAt }
    invoices { id kind number issuedAt total }
  }
}`,
  login: `mutation Login($email: String!, $password: String!) { customerLogin(email: $email, password: $password) { token customer { firstName } userErrors { code field message } } }`,
  register: `mutation Register($input: RegisterInput!) { customerRegister(input: $input) { token customer { firstName } userErrors { code field message } } }`,
  customerUpdate: `mutation CustomerUpdate($input: CustomerUpdateInput!) { customerUpdate(input: $input) { customer { firstName } userErrors { code field message } } }`,
  resetRequest: `mutation ResetRequest($email: String!, $resetUrl: String!) { customerPasswordResetRequest(email: $email, resetUrl: $resetUrl) { ok message userErrors { message } } }`,
  resetConfirm: `mutation ResetConfirm($token: String!, $password: String!) { customerPasswordResetConfirm(token: $token, password: $password) { token userErrors { field message } } }`,
  wishlist: `query Wishlist { wishlist { refs items { ref title brand image price inStock } } }`,
  wishlistSet: `mutation WishlistSet($refs: [ID!]!) { wishlistSet(refs: $refs) { wishlist { refs } userErrors { message } } }`,
  review: `mutation Review($ref: ID!, $input: ReviewInput!) { reviewSubmit(ref: $ref, input: $input) { ok message userErrors { field message } } }`,
  returnRequest: `mutation Return($input: ReturnInput!) { returnRequest(input: $input) { ok message result userErrors { field message } } }`,
  orderCancel: `mutation Cancel($number: String!, $email: String) { orderCancel(number: $number, email: $email) { ok message userErrors { message } } }`,
  orderReorder: `mutation Reorder($number: String!, $email: String) { orderReorder(number: $number, email: $email) { cart { id itemCount } userErrors { message } } }`,
  newsletter: `mutation Newsletter($email: String!, $consent: Boolean!) { newsletterSubscribe(email: $email, consent: $consent) { ok message userErrors { message } } }`,
  track: `mutation Track($events: [TrackEventInput!]!) { trackEvents(events: $events) { recorded } }`,
  page: `query Page($slug: String!, $seoPath: String!, $first: Int, $offset: Int, $sort: String, $language: String) {
  page(slug: $slug) { ${PAGE} ${PAGE_PRODUCTS} }
  seo(path: $seoPath) { ${SEO} }
}`,
  deal: `query Deal($slug: String!, $seoPath: String!, $first: Int, $offset: Int, $sort: String, $language: String) {
  deal(slug: $slug) { ${PAGE} ${PAGE_PRODUCTS} }
  seo(path: $seoPath) { ${SEO} }
}`,
  deals: `query Deals { deals(includeUpcoming: true) { slug title excerpt image url startsAt endsAt ${DEAL} } seo(path: "/deals") { ${SEO} } }`,
  brandBySlug: `query BrandBySlug($slug: String!) { brandPage(slug: $slug) { brand url } }`,
  productCms: `query ProductCms($brand: String, $category: String, $withBrand: Boolean!) {
  blocks(placement: "product_info", brand: $brand, category: $category) { ${BLOCK} }
  brandPage(brand: $brand) @include(if: $withBrand) { title url logo }
}`,
};

// ---------------------------------------------------------------- winkelgegevens (gecachet)

const shell = { at: 0, data: null, loading: null };
async function shopShell() {
  if (shell.data && Date.now() - shell.at < 5 * 60_000) return shell.data;
  if (!shell.loading) {
    shell.loading = gql(null, 'shell', Q.shell).then((d) => { shell.data = d; shell.at = Date.now(); return d; }).finally(() => { shell.loading = null; });
  }
  return shell.data || shell.loading;
}

// ---------------------------------------------------------------- helpers

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (rq, n) => (n == null ? '' : new Intl.NumberFormat(LOCALE[rq.lang], { style: 'currency', currency: 'EUR' }).format(n));
const date = (rq, d) => (d ? new Intl.DateTimeFormat(LOCALE[rq.lang], { dateStyle: 'medium' }).format(new Date(d)) : '');
const dateTime = (rq, d) => (d ? new Intl.DateTimeFormat(LOCALE[rq.lang], { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Amsterdam' }).format(new Date(d)) : '');
const url = (p, params) => {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (Array.isArray(v)) v.filter((x) => x !== '' && x != null).forEach((x) => qs.append(k, x));
    else if (v != null && v !== '' && v !== false) qs.append(k, v);
  }
  const s = qs.toString();
  return `${BASE}${p}${s ? `?${s}` : ''}`;
};
const slugify = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70) || 'product';
const productUrl = (p, extra) => url(`/p/${slugify(p.title)}--${encodeURIComponent(p.ref)}`, extra);
const catUrl = (pathStr) => `${BASE}/c/${String(pathStr).split('>').map((s) => encodeURIComponent(s.trim())).join('/')}`;
/** Nette naam: feeds leveren soms slugs ("heren-kleding"). */
const nice = (x) => { const v = String(x || '').trim(); return /^[a-z0-9-]+$/.test(v) && v.includes('-') ? v.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()) : v; };
const catName = (c) => nice(String(c || '').split('>').map((s) => s.trim()).filter(Boolean).at(-1) || '');
/** Productkenmerken voor klanten: geen interne velden (nimbi_*, type), nette namen. */
const publicAttrs = (a) => Object.entries(a || {}).filter(([k, v]) => v != null && v !== '' && !/^(nimbi_|_)/i.test(k) && !['type', 'id', 'group_key'].includes(k.toLowerCase()))
  .map(([k, v]) => [nice(k.split('.').at(-1).replace(/_/g, ' ')).replace(/^./, (c) => c.toUpperCase()), v]);
const img = (src, w = 600) => {
  if (!src) return '';
  try { const u = new URL(src); if (u.hostname === 'cdn.shopify.com') u.searchParams.set('width', String(w)); return u.toString(); } catch { return src; }
};
const stars = (n) => { const r = Math.round(Number(n) || 0); return `<span class="stars" aria-label="${r}/5">${'★'.repeat(r)}${'☆'.repeat(5 - r)}</span>`; };
/** Feedteksten zijn soms HTML: alleen tekst en alinea's overhouden. */
const plain = (html) => String(html || '').replace(/<\s*(br|\/p|\/li|\/h\d|\/div)\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&rsquo;/g, "'").split(/\n+/).map((s) => s.trim()).filter(Boolean);
const cookieOpts = (maxAge) => `Path=${BASE || '/'}; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
function parseCookies(h) {
  const out = {};
  for (const part of String(h || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* kapotte cookie */ } }
  }
  return out;
}
const setCookie = (rq, name, value, maxAge) => rq.cookiesOut.push(`${name}=${encodeURIComponent(value)}; ${cookieOpts(maxAge)}`);
const flash = (rq, msg, kind = 'ok') => setCookie(rq, COOKIE.flash, JSON.stringify({ msg, kind }), 60);
const userErr = (r) => (r?.userErrors?.length ? r.userErrors.map((e) => e.message).join(' ') : null);

// ---------------------------------------------------------------- CMS-helpers

/** Categoriepad "Dames > Jassen" → "dames/jassen", zoals de Nimbi-winkel zijn categorie-adressen maakt (/categorie/<slug>). */
const categorySlug = (pathStr) => String(pathStr || '').split('>').map((x) => x.trim().toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/&/g, ' en ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')).filter(Boolean).join('/');
/** Afbeelding uit het CMS: absoluut adres, of een upload (/api/files/…) die de browser bij de Nimbi-API ophaalt. Anders niets. */
const asset = (src) => {
  const s = String(src || '');
  if (/^\/api\/files\/[A-Za-z0-9/_.-]+$/.test(s)) return `${FILES_ORIGIN}${s}`;
  return /^https?:\/\/[^\s"'<>]+$/i.test(s) ? s : '';
};
/**
 * Pad zoals de Nimbi-winkel het schrijft (vanaf de winkelroot) → adres in deze demo (onder BASE).
 * De meeste paden zijn gelijk (/pagina, /merk, /deal, /deals, /blog, /p/<ref>); een paar heten hier anders.
 */
function shopHref(h) {
  const v = String(h || '').trim();
  if (!v) return null;
  if (/^(https?:|mailto:|tel:)/i.test(v)) return v;
  if (!v.startsWith('/') || v.startsWith('//')) return null;
  if (v.startsWith('/api/')) return `${FILES_ORIGIN}${v}`;
  if (v === BASE || v.startsWith(`${BASE}/`)) return v;
  if (/^\/\?q=/.test(v)) return `${BASE}/zoeken${v.slice(1)}`;
  if (/^\/producten(\?|$)/.test(v)) return `${BASE}/zoeken${v.slice(10)}`;
  if (v.startsWith('/c/')) return `${BASE}/collectie/${v.slice(3)}`; // in de Nimbi-winkel is /c/ een collectie, hier een categorie
  return `${BASE}${v}`;
}
/** Link-object uit de thema-secties { type, value } → adres in deze demo. */
function linkHref(link) {
  if (!link || typeof link !== 'object') return null;
  const v = String(link.value ?? '');
  switch (link.type) {
    case 'home': return `${BASE}/`;
    case 'all': return `${BASE}/zoeken`;
    case 'collection': return `${BASE}/collectie/${encodeURIComponent(v)}`;
    case 'category': return v ? catUrl(v) : null;
    case 'page': return `${BASE}/pagina/${encodeURIComponent(v)}`;
    case 'blog': return `${BASE}/blog`;
    case 'search': return url('/zoeken', { q: v });
    case 'url': return shopHref(v);
    default: return null;
  }
}
/**
 * bodyHtml van de server is al veilig (ge-escaped, vaste opmaak, gecontroleerde links). Alleen de interne adressen
 * gaan naar deze demo: href="/merk/x" → BASE/merk/x, src="/api/files/…" → de Nimbi-API.
 */
const cmsHtml = (html) => String(html || '').replace(/(\s(?:href|src))="(\/(?!\/)[^"]*)"/g, (_m, attr, v) => {
  const to = shopHref(v.replace(/&amp;/g, '&'));
  return to ? `${attr}="${esc(to)}"` : `${attr}="#"`;
});
/** Statische blokken (Webshop > CMS > Blokken) op een plek in de pagina. */
const blocksHtml = (list, place) => (list?.length ? `<div class="cms-blocks cms-${esc(place)}">${list.map((b) => `<div class="cms-block" data-block="${esc(b.identifier)}">${b.title ? `<b class="cms-block-title">${esc(b.title)}</b>` : ''}<div class="cms-body">${cmsHtml(b.bodyHtml)}</div></div>`).join('')}</div>` : '');
const cssUrl = (u) => String(u).replace(/['"()\\\s]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
/** Platte tekst uit een sectie (geen opmaak): alinea's op witregels. */
const paras = (txt) => String(txt || '').split(/\n{2,}|\r?\n/).map((x) => x.trim()).filter(Boolean).map((x) => `<p>${esc(x)}</p>`).join('');

/** seo(path:) bruikbaar? Alleen een bestaande pagina (status 200) vervangt de eigen kop. */
const seoOk = (m) => (m && m.status === 200 && m.title ? m : null);
/** Pad voor seo(path:): de taal gaat als ?lang= mee (titels en omschrijvingen in die taal). */
const seoPath = (rq, p) => `${p}${rq.lang !== 'nl' ? `${p.includes('?') ? '&' : '?'}lang=${rq.lang}` : ''}`;
/**
 * JSON-LD uit seo() verwijst naar de door Nimbi gehoste winkel. Hier draait de winkel elders: de adressen van de
 * winkel herschrijven we naar deze demo (zelfde vertaling als shopHref). De winkelroot halen we uit canonical.
 */
function seoJsonLd(m, askedPath) {
  const list = Array.isArray(m?.jsonLd) ? m.jsonLd : [];
  const canon = String(m?.canonical || '').split('?')[0].replace(/\/$/, '');
  const p = askedPath.split('?')[0].replace(/\/$/, '');
  const root = p && canon.endsWith(p) ? canon.slice(0, canon.length - p.length) : (!p ? canon : '');
  if (!/^https?:\/\/[^"\s]+$/.test(root)) return list;
  const re = new RegExp(`^${root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=/|\\?|$)`);
  const walk = (x) => (typeof x === 'string' ? (re.test(x) ? `${ORIGIN}${shopHref(x.replace(re, '') || '/') || `${BASE}/`}` : x)
    : Array.isArray(x) ? x.map(walk) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y)])) : x);
  return list.map(walk);
}
/** Kop voor layout() uit seo(path:): titel, omschrijving, robots, afbeelding, og:type en JSON-LD. */
const seoHead = (m, askedPath) => (seoOk(m) ? { title: m.title, description: m.description || '', robots: m.robots, image: asset(m.image) || null, ogType: m.ogType || 'website', jsonLd: seoJsonLd(m, askedPath) } : null);

/** Aftelklok: de server zet de begintijd neer (werkt zonder JavaScript), een klein script telt per seconde af. */
function countdownText(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const d = Math.floor(s / 86400);
  const two = (n) => String(n).padStart(2, '0');
  return `${d ? `${d}d ` : ''}${two(Math.floor((s % 86400) / 3600))}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}`;
}
const countdown = (rq, sec, key) => `<span class="countdown" data-countdown="${Math.max(0, Math.floor(Number(sec) || 0))}" data-done="${esc(t(rq.lang, key === 'deal_starts_in' ? 'deal_started' : 'deal_ended'))}">${t(rq.lang, key, { t: `<time>${countdownText(sec)}</time>` })}</span>`;
const COUNTDOWN_JS = `<script>(function(){var els=document.querySelectorAll('[data-countdown]');if(!els.length)return;var t0=Date.now();
function f(s){var d=Math.floor(s/86400),h=Math.floor(s%86400/3600),m=Math.floor(s%3600/60),x=s%60,p=function(n){return(n<10?'0':'')+n};return(d?d+'d ':'')+p(h)+':'+p(m)+':'+p(x)}
function tick(){var gone=Math.floor((Date.now()-t0)/1000);els.forEach(function(el){var left=Number(el.getAttribute('data-countdown'))-gone,tm=el.querySelector('time');
if(left<=0){el.textContent=el.getAttribute('data-done');el.classList.add('done')}else if(tm){tm.textContent=f(left)}})}
setInterval(tick,1000)})();</script>`;
/** Deal-badge + klok (lopend of nog niet begonnen) voor kaart en dealpagina. */
function dealStatus(rq, d) {
  if (!d) return '';
  if (d.active) return `${d.countdown && d.secondsLeft != null ? countdown(rq, d.secondsLeft, 'deal_ends_in') : ''}`;
  if (d.secondsToStart != null) return countdown(rq, d.secondsToStart, 'deal_starts_in');
  return `<span class="countdown done">${t(rq.lang, 'deal_ended')}</span>`;
}
function dealCard(rq, p) {
  // pages.deals (PageLink) heeft geen deal-info: die lopen nu; de klok rekenen we uit endsAt.
  const d = p.deal || { active: true, countdown: !!p.endsAt, secondsLeft: p.endsAt ? Math.max(0, Math.round((Date.parse(p.endsAt) - Date.now()) / 1000)) : null };
  return `<a class="deal-card ${d.active ? '' : 'upcoming'}" href="${shopHref(p.url) || `${BASE}/deal/${encodeURIComponent(p.slug)}`}">
    <div class="deal-img">${asset(p.image) ? `<img loading="lazy" src="${esc(asset(p.image))}" alt="">` : '<div class="blog-ph"></div>'}${d.badge ? `<span class="badge">${esc(d.badge)}</span>` : ''}${!d.active && d.secondsToStart != null ? `<span class="badge badge-soft">${t(rq.lang, 'upcoming')}</span>` : ''}</div>
    <div><h3>${esc(p.title)}</h3>${p.excerpt ? `<p>${esc(p.excerpt)}</p>` : ''}${dealStatus(rq, d)}<span class="link-more">${t(rq.lang, 'view_deal')} →</span></div></a>`;
}

/**
 * Secties van een CMS-pagina (zelfde soorten als de homepage van de Nimbi-winkel). Secties met producten
 * (uitgelichte collectie/categorie) halen we samen op in één extra aanroep, met aliassen per sectie.
 */
async function sectionData(rq, sections) {
  const parts = []; const defs = []; const vars = { language: rq.lang };
  (sections || []).forEach((s, i) => {
    const st = s.settings || {};
    const limit = Math.max(2, Math.min(24, Number(st.limit) || 8));
    if (s.type === 'featured_collection' && st.collection) {
      defs.push(`$h${i}: String!`); vars[`h${i}`] = String(st.collection);
      parts.push(`s${i}: collection(handle: $h${i}, first: ${limit}) { collection { title } nodes { ${CARD} } }`);
    } else if (s.type === 'featured_category' && st.category) {
      defs.push(`$c${i}: String`); vars[`c${i}`] = String(st.category);
      parts.push(`s${i}: products(categoryPrefix: $c${i}, first: ${limit}, inStock: true, language: $language) { nodes { ${CARD} } }`);
    }
  });
  if (!parts.length) return {};
  const q = `query Sections($language: String${defs.length ? `, ${defs.join(', ')}` : ''}) {\n  ${parts.join('\n  ')}\n}`;
  return gql(rq, 'secties (producten)', q, vars).catch(() => ({}));
}
function sectionsHtml(rq, sections, data = {}) {
  const L = rq.lang;
  const btn = (label, href, cls = 'btn btn-primary') => (label && href ? `<a class="${cls}" href="${esc(href)}">${esc(label)}</a>` : '');
  return (sections || []).map((s, i) => {
    const st = s.settings || {};
    const im = asset(st.image);
    switch (s.type) {
      case 'hero': return `<section class="cms-hero h-${esc(st.height || 'medium')} a-${st.align === 'left' ? 'left' : 'center'}" ${im ? `style="--img:url('${esc(cssUrl(im))}');--ov:${Math.max(0, Math.min(80, Number(st.overlay ?? 30))) / 100}"` : ''}>
        <div>${st.title ? `<h2>${esc(st.title)}</h2>` : ''}${st.text ? `<p>${esc(st.text)}</p>` : ''}${btn(st.button_label, linkHref(st.button_link))}</div></section>`;
      case 'image_banner': return im ? `<section class="cms-banner">${linkHref(st.link) && !st.button_label ? `<a href="${esc(linkHref(st.link))}">` : ''}<img loading="lazy" src="${esc(im)}" alt="${esc(st.image_alt || '')}">${linkHref(st.link) && !st.button_label ? '</a>' : ''}
        ${st.title || st.text || st.button_label ? `<div>${st.title ? `<h2>${esc(st.title)}</h2>` : ''}${st.text ? `<p>${esc(st.text)}</p>` : ''}${btn(st.button_label, linkHref(st.link))}</div>` : ''}</section>` : '';
      case 'text_image': return `<section class="cms-ti ${st.image_position === 'right' ? 'img-right' : ''}">${im ? `<img loading="lazy" src="${esc(im)}" alt="${esc(st.image_alt || '')}">` : ''}
        <div>${st.title ? `<h2>${esc(st.title)}</h2>` : ''}${paras(st.text)}${btn(st.button_label, linkHref(st.link), 'btn btn-ghost')}</div></section>`;
      case 'rich_text': return `<section class="cms-rich ${st.align === 'center' ? 'center' : ''}">${st.title ? `<h2>${esc(st.title)}</h2>` : ''}${paras(st.text)}</section>`;
      case 'usp_bar': return (st.items || []).length ? `<section class="usp cms-usp">${st.items.map((x) => `<div><b>✓ ${esc(x.text)}</b></div>`).join('')}</section>` : '';
      case 'featured_collection': {
        const c = data[`s${i}`];
        if (!c?.nodes?.length) return '';
        return `<section class="block"><div class="block-head"><h2>${esc(st.title || c.collection?.title || '')}</h2>${st.show_link !== false ? `<a href="${BASE}/collectie/${encodeURIComponent(st.collection)}">${t(L, 'view_all')} →</a>` : ''}</div>${grid(rq, c.nodes)}</section>`;
      }
      case 'featured_category': {
        const c = data[`s${i}`];
        if (!c?.nodes?.length) return '';
        return `<section class="block"><div class="block-head"><h2>${esc(st.title || catName(st.category))}</h2>${st.show_link !== false ? `<a href="${catUrl(st.category)}">${t(L, 'view_all')} →</a>` : ''}</div>${grid(rq, c.nodes)}</section>`;
      }
      case 'collections_list': {
        const all = rq.shell?.collections || [];
        const list = (st.handles?.length ? st.handles.map((h) => all.find((c) => c.handle === h)).filter(Boolean) : all).slice(0, 12);
        return list.length ? `<section class="block">${st.title ? `<div class="block-head"><h2>${esc(st.title)}</h2></div>` : ''}<div class="cat-tiles">${list.map((c) => `<a href="${BASE}/collectie/${encodeURIComponent(c.handle)}"><b>${esc(c.title)}</b>${c.description ? `<span>${esc(String(c.description).slice(0, 80))}</span>` : ''}</a>`).join('')}</div></section>` : '';
      }
      case 'newsletter': {
        const nl = rq.shell?.shop?.newsletter;
        return nl?.enabled ? `<section class="cms-rich center"><h2>${esc(st.title || nl.title || t(L, 'newsletter'))}</h2>${paras(st.text || nl.text)}<form class="newsletter inline" method="post" action="${BASE}/nieuwsbrief"><div><input type="email" name="email" required placeholder="${t(L, 'email')}"><button class="btn btn-primary">${t(L, 'subscribe')}</button></div><label><input type="checkbox" name="consent" value="1" required> ${esc(nl.consentText || t(L, 'newsletter_consent'))}</label></form></section>` : '';
      }
      default: return ''; // widgets, catalog: in deze demo niet (de productlijst van de pagina staat er al onder)
    }
  }).join('\n');
}
/** Producten van een CMS-pagina met sorteren en bladeren (?sort=, ?pagina=). */
function pageProductsHtml(rq, p, { here, page, sort, heading }) {
  const L = rq.lang;
  const r = p.products;
  if (!r?.totalCount) return '';
  const pages = Math.max(1, Math.ceil(r.totalCount / PAGE_SIZE));
  const link = (n) => url(here.slice(BASE.length), { sort, pagina: n > 1 ? n : null });
  return `<section class="block" id="producten"><div class="block-head"><div><h2>${esc(heading)}</h2><div class="muted small">${r.totalCount === 1 ? t(L, 'product_1') : t(L, 'products_n', { n: r.totalCount.toLocaleString(LOCALE[L]) })}</div></div>
  <form method="get" action="${here}"><select name="sort" data-autosubmit aria-label="${t(L, 'sort')}">${SORTS.map((x) => `<option value="${x}" ${x === sort ? 'selected' : ''}>${t(L, SORT_LABEL[x])}</option>`).join('')}</select></form></div>
  ${grid(rq, r.nodes)}
  ${pages > 1 ? `<nav class="pager">${page > 1 ? `<a class="btn btn-ghost" href="${link(page - 1)}#producten">← ${t(L, 'prev')}</a>` : ''}<span class="muted">${t(L, 'page_x', { p: page, n: pages })}</span>${page < pages ? `<a class="btn btn-primary" href="${link(page + 1)}#producten">${t(L, 'next')} →</a>` : ''}</nav>` : ''}</section>`;
}
const listParams = (params) => ({
  page: Math.max(1, Number.parseInt(params.get('pagina'), 10) || 1),
  sort: SORTS.includes(params.get('sort') || '') ? (params.get('sort') || '') : '',
});

// ---------------------------------------------------------------- HTML-blokken

function productCard(rq, p, { query = null, pos = null } = {}) {
  const pct = p.salePct || (p.listPrice && p.price && p.listPrice > p.price ? Math.round((1 - p.price / p.listPrice) * 100) : 0);
  const price = p.priceMax && p.price && p.priceMax > p.price ? t(rq.lang, 'from', { p: money(rq, p.price) }) : money(rq, p.price);
  const badge = (p.badges || []).find((b) => b.kind !== 'sale');
  return `<a class="card" href="${productUrl(p, query ? { zoek: query, pos } : null)}">
    <div class="card-img">${p.image ? `<img loading="lazy" src="${esc(img(p.image, 500))}" alt="${esc(p.title)}">` : '<div class="noimg"></div>'}
      ${pct ? `<span class="badge">-${pct}%</span>` : ''}${badge ? `<span class="badge badge-soft">${esc(badge.label)}</span>` : ''}${p.inStock === false ? `<span class="badge badge-muted">${t(rq.lang, 'sold_out')}</span>` : ''}</div>
    <div class="card-body">
      <div class="card-brand">${esc(p.brand || '')}</div>
      <div class="card-title">${esc(p.title)}</div>
      ${p.rating?.count ? `<div class="card-rating">${stars(p.rating.average)} <span>(${p.rating.count})</span></div>` : ''}
      <div class="card-price">${pct && p.listPrice ? `<s>${money(rq, p.listPrice)}</s> ` : ''}<strong>${price}</strong></div>
      ${p.merchant?.name ? `<div class="card-merchant">${esc(p.merchant.name)}</div>` : ''}
    </div>
  </a>`;
}
const grid = (rq, list, opts) => `<div class="grid">${list.map((p, i) => productCard(rq, p, opts?.query ? { query: opts.query, pos: (opts.offset || 0) + i + 1 } : {})).join('')}</div>`;

/**
 * seo: kop uit seo(path:) (zie seoHead). Die gaat voor titel, omschrijving, robots, og:image/type en JSON-LD;
 * canonical blijft het adres in deze demo. noindex van de demo zelf (filters, bladeren) wint altijd.
 */
function layout(rq, { title = '', body, description = '', canonical = '', og = null, jsonLd = null, noindex = false, seo = null }) {
  const s = rq.shell;
  const L = rq.lang;
  const cats = (s?.categories || []).slice(0, 7);
  const footerPages = s?.pages?.footer || [];
  const count = rq.header?.cart?.itemCount || 0;
  const who = rq.header?.customer;
  const fl = rq.flash;
  const desc = seo?.description || description || t(L, 'hero_title');
  const fullTitle = seo?.title || (title ? `${title} · ${SHOP_NAME}` : SHOP_NAME);
  const robots = noindex ? 'noindex' : seo?.robots || '';
  const lds = [...(jsonLd ? [jsonLd] : []), ...(seo?.jsonLd || [])];
  const ogImage = seo?.image || og?.image;
  const menuPages = (s?.pages?.menu || []).map((p) => ({ ...p, href: shopHref(p.url) || `${BASE}/pagina/${encodeURIComponent(p.slug)}` }));
  return `<!doctype html>
<html lang="${L}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(fullTitle)}</title>
<meta name="description" content="${esc(desc.slice(0, 160))}">
${robots ? `<meta name="robots" content="${esc(robots)}">` : ''}
${canonical ? `<link rel="canonical" href="${esc(ORIGIN + canonical)}">` : ''}
<meta property="og:site_name" content="${esc(SHOP_NAME)}"><meta property="og:title" content="${esc(seo?.title || title || SHOP_NAME)}"><meta property="og:description" content="${esc(desc.slice(0, 200))}">
<meta property="og:type" content="${esc(seo?.ogType || og?.type || 'website')}">${ogImage ? `<meta property="og:image" content="${esc(ogImage)}">` : `<meta property="og:image" content="${ORIGIN}${BASE}/static/nimbi-beeldmerk.svg">`}
${canonical ? `<meta property="og:url" content="${esc(ORIGIN + canonical)}">` : ''}
<link rel="icon" href="${BASE}/static/nimbi-beeldmerk.svg">
<link rel="stylesheet" href="${BASE}/static/shop.css?v=11">
${lds.map((x) => `<script type="application/ld+json">${JSON.stringify(x).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')}</script>`).join('\n')}
</head>
<body data-base="${BASE}">
${s?.announcement?.length ? `<div class="announcement">${s.announcement.map((b) => `<div class="cms-body" data-block="${esc(b.identifier)}">${cmsHtml(b.bodyHtml)}</div>`).join('')}</div>` : ''}
<div class="topbar">${t(L, 'topbar', { days: s?.shop?.returnDays || 30 })}</div>
<header class="header">
  <div class="wrap header-row">
    <button class="icon-btn nav-toggle" data-nav-toggle aria-label="${t(L, 'menu')}"><svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M3 6h18v1.6H3zm0 5.2h18v1.6H3zm0 5.2h18V18H3z"/></svg></button>
    <a class="logo" href="${BASE}/" aria-label="${esc(SHOP_NAME)}"><img src="${BASE}/static/nimbi-logo-inkt.svg" alt="Nimbi"><span class="logo-tag">winkel</span></a>
    <form class="search" action="${BASE}/zoeken" role="search" data-suggest>
      <input name="q" value="${esc(rq.q || '')}" placeholder="${t(L, 'search_ph')}" aria-label="${t(L, 'search')}" autocomplete="off">
      <button aria-label="${t(L, 'search')}"><svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M10 4a6 6 0 104.47 10.03l4.75 4.75 1.06-1.06-4.75-4.75A6 6 0 0010 4zm0 1.5a4.5 4.5 0 110 9 4.5 4.5 0 010-9z"/></svg></button>
      <div class="suggest" data-suggest-box hidden></div>
    </form>
    <div class="header-icons">
      <a class="icon-btn" href="${BASE}/verlanglijst" aria-label="${t(L, 'wishlist')}"><svg viewBox="0 0 24 24" width="21" height="21"><path fill="currentColor" d="M12 20.3l-1.1-1C6 14.9 3 12.2 3 8.9 3 6.2 5.1 4 7.8 4c1.5 0 3 .7 4.2 1.9C13.2 4.7 14.7 4 16.2 4 18.9 4 21 6.2 21 8.9c0 3.3-3 6-7.9 10.4l-1.1 1zM7.8 5.6c-1.8 0-3.2 1.5-3.2 3.3 0 2.5 2.7 5 7.4 9.2 4.7-4.2 7.4-6.7 7.4-9.2 0-1.8-1.4-3.3-3.2-3.3-1.3 0-2.6.8-3.2 2h-2c-.6-1.2-1.9-2-3.2-2z"/></svg></a>
      <a class="icon-btn" href="${BASE}/account" aria-label="${t(L, 'account')}"><svg viewBox="0 0 24 24" width="21" height="21"><path fill="currentColor" d="M12 12a4.5 4.5 0 100-9 4.5 4.5 0 000 9zm0-1.6a2.9 2.9 0 110-5.8 2.9 2.9 0 010 5.8zM4 20.5c0-3.6 3.6-6 8-6s8 2.4 8 6V21h-1.6v-.5c0-2.6-2.8-4.4-6.4-4.4s-6.4 1.8-6.4 4.4v.5H4z"/></svg>${who ? `<span class="who">${esc(who.firstName || '')}</span>` : ''}</a>
      <a class="icon-btn cart-link" href="${BASE}/winkelwagen" aria-label="${t(L, 'cart')}"><svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M7 4h-3v1.5h1.9l2.2 9.2A2 2 0 0010 16.2h7.6a2 2 0 001.9-1.5L21 8H8.1L7 4zm1.5 5.5h10.6l-1.1 4.8a.5.5 0 01-.5.4H10a.5.5 0 01-.5-.4L8.5 9.5zM10 18a1.5 1.5 0 100 3 1.5 1.5 0 000-3zm7 0a1.5 1.5 0 100 3 1.5 1.5 0 000-3z"/></svg>${count ? `<span class="cart-count">${count}</span>` : ''}</a>
    </div>
  </div>
  <nav class="wrap nav" data-nav>
    <a href="${BASE}/zoeken">${t(L, 'all')}</a>
    <a class="nav-sale" href="${BASE}/sale">${t(L, 'sale')}</a>
    ${cats.map((c) => `<div class="nav-item"><a href="${catUrl(c.path)}">${esc(nice(c.name))}</a>${c.children?.length ? `<div class="mega"><a class="mega-all" href="${catUrl(c.path)}">${t(L, 'all')} ${esc(nice(c.name).toLowerCase())}</a>${c.children.slice(0, 12).map((ch) => `<a href="${catUrl(ch.path)}">${esc(nice(ch.name))} <span>${ch.count}</span></a>`).join('')}</div>` : ''}</div>`).join('')}
    <a href="${BASE}/merken">${t(L, 'brands')}</a>
    ${(s?.pages?.deals || []).length ? `<a class="nav-sale" href="${BASE}/deals">${t(L, 'deals')}</a>` : ''}
    ${(s?.pages?.blog || []).length ? `<a href="${BASE}/blog">${t(L, 'blog')}</a>` : ''}
    ${menuPages.map((p) => `<a href="${esc(p.href)}">${esc(p.title)}</a>`).join('')}
  </nav>
</header>
${s?.headerBlocks?.length ? `<div class="wrap">${blocksHtml(s.headerBlocks, 'header')}</div>` : ''}
${fl ? `<div class="wrap"><div class="flash flash-${fl.kind === 'err' ? 'err' : 'ok'}">${esc(fl.msg)}</div></div>` : ''}
<main class="wrap main">${body}</main>
${s?.footerBlocks?.length ? `<div class="wrap">${blocksHtml(s.footerBlocks, 'footer')}</div>` : ''}
<footer class="footer">
  <div class="wrap footer-grid">
    <div><img class="footer-logo" src="${BASE}/static/nimbi-logo-wit.svg" alt="Nimbi">
      <p>${t(L, 'footer_text', { u: DOCS })}</p>
      ${s?.shop?.newsletter?.enabled ? `<form class="newsletter" method="post" action="${BASE}/nieuwsbrief"><b>${esc(s.shop.newsletter.title || t(L, 'newsletter'))}</b><div><input type="email" name="email" required placeholder="${t(L, 'email')}"><button>${t(L, 'subscribe')}</button></div><label><input type="checkbox" name="consent" value="1" required> ${esc(s.shop.newsletter.consentText || t(L, 'newsletter_consent'))}</label></form>` : ''}
    </div>
    <div><h4>${t(L, 'shop')}</h4><a href="${BASE}/zoeken">${t(L, 'all_products')}</a><a href="${BASE}/sale">${t(L, 'sale')}</a><a href="${BASE}/merken">${t(L, 'brands')}</a>${(s?.pages?.deals || []).length ? `<a href="${BASE}/deals">${t(L, 'deals')}</a>` : ''}${(s?.collections || []).map((c) => `<a href="${BASE}/collectie/${encodeURIComponent(c.handle)}">${esc(c.title)}</a>`).join('')}</div>
    <div><h4>${t(L, 'service')}</h4>${footerPages.map((p) => `<a href="${esc(shopHref(p.url) || `${BASE}/pagina/${encodeURIComponent(p.slug)}`)}">${esc(p.title)}</a>`).join('')}<a href="${BASE}/verzenden">${t(L, 'shipping_returns')}</a><a href="${BASE}/bestelling">${t(L, 'order_status')}</a>${s?.shop?.supportEmail ? `<a href="mailto:${esc(s.shop.supportEmail)}">${t(L, 'contact')}</a>` : ''}</div>
    <div><h4>${t(L, 'developers')}</h4><a href="${DOCS}" target="_blank" rel="noopener">${t(L, 'gql_docs')}</a><a href="#" data-gql-open>${t(L, 'gql_page')}</a>
      <h4 class="mt">${t(L, 'language')}</h4><div class="langs">${LANGS.map((l) => `<a class="${l === L ? 'on' : ''}" href="${url(`/taal/${l}`, { terug: rq.path })}" hreflang="${l}">${LANG_LABEL[l]}</a>`).join('')}</div></div>
  </div>
  <div class="wrap footer-bottom">© ${new Date().getFullYear()} Nimbi · ${esc(SHOP_NAME)}</div>
</footer>
${gqlPanel(rq)}
${body.includes('data-countdown') ? COUNTDOWN_JS : ''}
<script src="${BASE}/static/shop.js?v=11" defer></script>
</body>
</html>`;
}

function gqlPanel(rq) {
  const items = rq.log.map((e) => `<details class="gql-item">
    <summary><span class="gql-op">${esc(e.label)}</span><span class="gql-ms ${e.error ? 'err' : ''}">${e.error ? 'fout' : `${e.ms} ms`}</span></summary>
    <pre>${esc(e.query)}</pre>
    ${e.variables && Object.keys(e.variables).length ? `<div class="gql-vars">variables</div><pre>${esc(JSON.stringify(redact(e.variables), null, 2))}</pre>` : ''}
    ${e.error ? `<div class="gql-error">${esc(e.error)}</div>` : ''}
  </details>`).join('');
  return `<button class="gql-fab" data-gql-open title="GraphQL"><span>{ }</span> GraphQL · ${rq.log.length}</button>
<aside class="gql-panel" data-gql-panel hidden aria-label="GraphQL">
  <div class="gql-head"><div><b>Storefront GraphQL</b><small>POST /api/store/${esc(SLUG)}/graphql · geen API-sleutel nodig. Een ingelogde klant stuurt zijn token mee (Authorization: Bearer).</small></div><button data-gql-close aria-label="Sluiten">×</button></div>
  ${items || '<p class="gql-empty">Deze pagina gebruikt alleen de gecachte winkelgegevens (query Shell: winkel, menu, categorieën, collecties, merken, bundels), die elke 5 minuten worden ververst.</p>'}
  <a class="gql-docs" href="${DOCS}" target="_blank" rel="noopener">Documentatie →</a>
</aside>`;
}
/** Persoonsgegevens en wachtwoorden niet in het GraphQL-paneel. */
function redact(v) {
  const hide = new Set(['password', 'email', 'token', 'firstName', 'lastName', 'street', 'houseNr', 'houseNrExt', 'postcode', 'city', 'phone', 'currentPassword', 'newPassword']);
  const walk = (x) => (Array.isArray(x) ? x.map(walk) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, hide.has(k) && y ? '…' : walk(y)])) : x);
  return walk(v);
}

// ---------------------------------------------------------------- pagina's: catalogus

async function pageHome(rq) {
  const L = rq.lang;
  const s = rq.shell;
  const sp = seoPath(rq, '/');
  const d = await gql(rq, 'products (aanbevolen + sale) + blokken + seo', `query Home($language: String, $seoPath: String!) {
  featured: products(first: 8, inStock: true, language: $language) { nodes { ${CARD} } }
  sale: products(first: 8, inStock: true, sale: true, sort: "sale", language: $language) { totalCount nodes { ${CARD} } }
  homeTop: blocks(placement: "home_top") { ${BLOCK} }
  homeBottom: blocks(placement: "home_bottom") { ${BLOCK} }
  seo(path: $seoPath) { ${SEO} }
}`, { language: L, seoPath: sp });
  const merchants = s.facets.merchants.length;
  const blog = s.pages.blog.slice(0, 3);
  const deals = s.pages.deals.slice(0, 3);
  return layout(rq, {
    canonical: `${BASE}/`, seo: seoHead(d.seo, sp),
    body: `
${blocksHtml(d.homeTop, 'home_top')}
<section class="hero">
  <div class="hero-text">
    <span class="eyebrow">${t(L, 'hero_eyebrow')}</span>
    <h1>${t(L, 'hero_title')}</h1>
    <p>${t(L, 'hero_text', { n: s.facets.products.toLocaleString(LOCALE[L]), m: merchants })}</p>
    <div class="hero-cta"><a class="btn btn-primary" href="${BASE}/zoeken">${t(L, 'hero_cta')}</a><a class="btn btn-ghost" href="#" data-gql-open>${t(L, 'hero_gql')}</a></div>
  </div>
  <div class="hero-art" aria-hidden="true"><img src="${BASE}/static/nimbi-beeldmerk.svg" alt=""></div>
</section>
<section class="usp">
  <div><b>${t(L, 'usp1')}</b><span>${t(L, 'usp1_t')}</span></div>
  <div><b>${t(L, 'usp2')}</b><span>${t(L, 'usp2_t')}</span></div>
  <div><b>${t(L, 'usp3')}</b><span>${t(L, 'usp3_t')}</span></div>
</section>
${deals.length ? `<section class="block"><div class="block-head"><h2>${t(L, 'deals')}</h2><a href="${BASE}/deals">${t(L, 'all_deals')} →</a></div><div class="blog-grid">${deals.map((p) => dealCard(rq, p)).join('')}</div></section>` : ''}
<section class="cat-tiles">${s.categories.slice(0, 6).map((c) => `<a href="${catUrl(c.path)}"><b>${esc(nice(c.name))}</b><span>${t(L, 'products_n', { n: c.count.toLocaleString(LOCALE[L]) })}</span></a>`).join('')}</section>
<section class="block"><div class="block-head"><h2>${t(L, 'featured')}</h2><a href="${BASE}/zoeken">${t(L, 'view_all')} →</a></div>${grid(rq, d.featured.nodes)}</section>
${d.sale.nodes.length ? `<section class="block"><div class="block-head"><h2>${t(L, 'sale')}</h2><a href="${BASE}/sale">${t(L, 'more_sale')} →</a></div>${grid(rq, d.sale.nodes)}</section>` : ''}
${s.bundles.length ? `<section class="block"><div class="block-head"><h2>${t(L, 'bundles')}</h2></div><div class="bundles">${s.bundles.map((b) => bundleCard(rq, b)).join('')}</div></section>` : ''}
<section class="block"><div class="block-head"><h2>${t(L, 'popular_brands')}</h2><a href="${BASE}/merken">${t(L, 'all_brands')} →</a></div>
  <div class="chips">${s.facets.brands.slice(0, 16).map((b) => `<a class="chip" href="${BASE}/merk/${encodeURIComponent(b.value)}">${esc(b.value)}</a>`).join('')}</div></section>
${blog.length ? `<section class="block"><div class="block-head"><h2>${t(L, 'from_blog')}</h2><a href="${BASE}/blog">${t(L, 'blog')} →</a></div><div class="blog-grid">${blog.map((p) => blogCard(rq, p)).join('')}</div></section>` : ''}
${blocksHtml(d.homeBottom, 'home_bottom')}`,
  });
}

function bundleCard(rq, b) {
  const L = rq.lang;
  return `<form class="bundle" method="post" action="${BASE}/winkelwagen/toevoegen">
    <div><span class="eyebrow">${t(L, 'bundles')}</span><h3>${esc(b.title)}</h3>${b.description ? `<p>${esc(b.description)}</p>` : ''}
    <div class="muted small">${t(L, 'set_items')}:</div><ul>${b.items.map((i) => `<li>${i.quantity}× ${esc(i.title)}</li>`).join('')}</ul></div>
    <div class="bundle-buy"><div class="muted small">${t(L, 'set_price')}</div><div class="bundle-price">${money(rq, b.price)}</div>
    <input type="hidden" name="ref" value="${esc(b.ref)}"><input type="hidden" name="sku" value="${esc(b.ref)}"><input type="hidden" name="qty" value="1"><input type="hidden" name="terug" value="${esc(rq.path)}">
    <button class="btn btn-primary">${t(L, 'add_to_cart')}</button></div>
  </form>`;
}
function blogCard(rq, p) {
  return `<a class="blog-card" href="${BASE}/blog/${encodeURIComponent(p.slug)}">${asset(p.image) ? `<img loading="lazy" src="${esc(asset(p.image))}" alt="">` : '<div class="blog-ph"></div>'}
    <div><div class="muted small">${date(rq, p.publishedAt)}</div><h3>${esc(p.title)}</h3>${p.excerpt ? `<p>${esc(p.excerpt)}</p>` : ''}<span class="link-more">${t(rq.lang, 'read_more')} →</span></div></a>`;
}

const SORTS = ['', 'newest', 'price_asc', 'price_desc', 'popular', 'name'];
const SORT_LABEL = { '': 'sort_default', newest: 'sort_newest', price_asc: 'sort_price_asc', price_desc: 'sort_price_desc', popular: 'sort_popular', name: 'sort_name' };

/** Zoeken, categorie, merk en sale: één lijstpagina met facetten uit de API. */
async function pageList(rq, params, { mode, value = null, fromSlug = false }) {
  const L = rq.lang;
  // /merk/<slug> van een merkpagina (links uit pages.brands) → merknaam zoals in Product.brand; /merk/<merknaam> werkt ook.
  const known = mode === 'brand' ? (rq.shell.pages.brands || []).find((b) => b.slug === value || b.brand === value) : null;
  if (known?.brand) value = known.brand;
  const q = (params.get('q') || '').trim().slice(0, 100);
  const sel = { merk: params.getAll('merk'), maat: params.getAll('maat'), kleur: params.getAll('kleur'), winkel: params.getAll('winkel'), categorie: params.getAll('categorie') };
  const sort = SORTS.includes(params.get('sort') || '') ? (params.get('sort') || '') : '';
  const page = Math.max(1, Number.parseInt(params.get('pagina'), 10) || 1);
  const inStock = params.get('voorraad') !== '0';
  const min = Number(params.get('min')) || null;
  const max = Number(params.get('max')) || null;
  const vars = {
    search: q || null, brands: [...sel.merk, ...(mode === 'brand' ? [value] : [])].filter(Boolean), categories: sel.categorie.length ? sel.categorie : null,
    categoryPrefix: mode === 'category' ? value : null, merchants: sel.winkel.length ? sel.winkel : null, sizes: sel.maat.length ? sel.maat : null, colors: sel.kleur.length ? sel.kleur : null,
    minPrice: min, maxPrice: max, sale: mode === 'sale' || params.get('sale') === '1' || null, inStock: inStock || null, sort: sort || null,
    first: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE, language: L, withFacets: true,
  };
  if (!vars.brands.length) vars.brands = null;
  // CMS in dezelfde aanroep: blokken boven de lijst (category_top, met merk/categorie van de pagina), de merkpagina en seo(path:).
  const sp = mode === 'category' ? seoPath(rq, `/categorie/${categorySlug(value)}`) : mode === 'brand' ? seoPath(rq, known ? known.url : `/?merk=${encodeURIComponent(value)}`) : null;
  Object.assign(vars, { blockBrand: mode === 'brand' ? value : null, blockCategory: mode === 'category' ? value : null, brandName: mode === 'brand' ? value : null,
    withBrandPage: mode === 'brand', seoPath: sp || '/', withSeo: !!sp });
  const d = await gql(rq, mode === 'brand' ? 'products + merkpagina + blokken + seo' : sp ? 'products + blokken + seo' : 'products + blokken', Q.products, vars);
  const r = d.products;
  const bp = d.brandPage || null;
  // Kent de gecachte shell de merkpagina (nog) niet en levert de naam niets op: misschien is het een slug, één keer opzoeken.
  if (mode === 'brand' && !bp && !r.totalCount && !known && !fromSlug) {
    const b = (await gql(rq, 'brandPage (slug)', Q.brandBySlug, { slug: value }).catch(() => null))?.brandPage;
    if (b?.brand && b.brand !== value) return pageList(rq, params, { mode, value: b.brand, fromSlug: true });
  }
  if (r.redirect) return { redirect: /^https?:\/\//.test(r.redirect) ? r.redirect : r.redirect.startsWith('/') ? r.redirect : `${BASE}/zoeken?q=${encodeURIComponent(r.redirect)}` };
  if (q && page === 1) rq.searchQuery = q;
  let title = t(L, 'all_products');
  if (mode === 'search' && q) title = t(L, 'results_for', { q: esc(q) });
  else if (mode === 'category') title = esc(catName(value));
  else if (mode === 'brand') title = esc(bp ? (bp.productsTitle || t(L, 'brand_products', { b: value })) : value);
  else if (mode === 'sale') title = t(L, 'sale');
  const pages = Math.max(1, Math.ceil(r.totalCount / PAGE_SIZE));
  const keep = { q, merk: sel.merk, maat: sel.maat, kleur: sel.kleur, winkel: sel.winkel, categorie: sel.categorie, sort, voorraad: inStock ? null : '0', min: min || null, max: max || null };
  const here = rq.path;
  const pageLink = (p) => `${here}?${new URLSearchParams(Object.entries({ ...keep, pagina: p > 1 ? p : null }).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => [k, x]) : v ? [[k, v]] : []))).toString()}`;
  const facet = (key) => r.facets?.find((f) => f.key === key);
  const facetBox = (key, param, labelFn = (v) => v.label || v.value) => {
    const f = facet(key);
    if (!f || !f.values?.length) return '';
    const chosen = new Set(sel[param]);
    const vals = f.values.slice(0, key === 'category' ? 14 : 18);
    return `<details class="facet" ${chosen.size || key !== 'category' ? 'open' : ''}><summary>${esc(f.label)}</summary><div class="facet-list ${f.type === 'swatch' ? 'swatches' : ''}">
      ${vals.map((v) => `<label class="${chosen.has(v.value) ? 'on' : ''}"><input type="checkbox" name="${param}" value="${esc(v.value)}" ${chosen.has(v.value) ? 'checked' : ''} data-autosubmit>
        <span>${esc(key === 'category' ? catName(labelFn(v)) : labelFn(v))}</span>${v.count != null ? `<em>${v.count}</em>` : ''}</label>`).join('')}</div></details>`;
  };
  const priceF = facet('price');
  const anyFilter = sel.merk.length || sel.maat.length || sel.kleur.length || sel.winkel.length || sel.categorie.length || min || max;
  const crumbs = mode === 'category'
    ? String(value).split('>').map((x) => x.trim()).map((name, i, arr) => (i < arr.length - 1 ? `<a href="${catUrl(arr.slice(0, i + 1).join(' > '))}">${esc(nice(name))}</a>` : esc(nice(name)))).join(' / ')
    : title;
  // Merkpagina uit het CMS: logo, tekst en secties boven de gewone (filterbare) productlijst van het merk.
  const brandHead = bp ? `<section class="brand-head">${asset(bp.logo) ? `<img class="brand-logo" src="${esc(asset(bp.logo))}" alt="${esc(bp.brand || bp.title)}">` : ''}
  <div><h1>${esc(bp.title)}</h1>${bp.bodyHtml ? `<div class="prose cms-body">${cmsHtml(bp.bodyHtml)}</div>` : bp.excerpt ? `<p class="muted">${esc(bp.excerpt)}</p>` : ''}</div></section>
  ${sectionsHtml(rq, bp.sections, await sectionData(rq, bp.sections))}` : '';
  const brandCanon = bp ? shopHref(bp.url) : null;
  return layout(rq, {
    title: bp ? (bp.seoTitle || bp.title) : title.replace(/<[^>]+>/g, '').replace(/&[a-z#0-9]+;/g, ''), description: bp ? (bp.seoDescription || bp.excerpt || '') : '',
    noindex: !!(q || anyFilter || page > 1), og: bp && asset(bp.image || bp.logo) ? { image: asset(bp.image || bp.logo) } : null,
    canonical: mode === 'search' ? '' : brandCanon || here, seo: sp ? seoHead(d.seo, sp) : null,
    body: `
<div class="crumbs"><a href="${BASE}/">${t(L, 'home')}</a> / ${mode === 'brand' ? `<a href="${BASE}/merken">${t(L, 'brands')}</a> / ${esc(bp?.brand || value)}` : crumbs}</div>
${brandHead}
${blocksHtml(d.blocks, 'category_top')}
${r.banner ? `<div class="banner">${r.banner.image ? `<img src="${esc(r.banner.image)}" alt="">` : ''}<div>${r.banner.title ? `<b>${esc(r.banner.title)}</b>` : ''}${r.banner.text ? `<span>${esc(r.banner.text)}</span>` : ''}</div>${r.banner.url ? `<a class="btn btn-ghost" href="${esc(r.banner.url)}">→</a>` : ''}</div>` : ''}
<form class="list" method="get" action="${here}" data-filter-form>
  <input type="hidden" name="q" value="${esc(q)}">
  <aside class="filters" data-filters>
    <div class="filters-head"><b>${t(L, 'filters')}</b>${anyFilter ? `<a href="${here}${q ? `?q=${encodeURIComponent(q)}` : ''}">${t(L, 'clear')}</a>` : ''}</div>
    ${mode !== 'category' ? facetBox('category', 'categorie') : ''}
    ${mode !== 'brand' ? facetBox('brand', 'merk') : ''}
    ${facetBox('size', 'maat')}
    ${facetBox('color', 'kleur')}
    ${facetBox('merchant', 'winkel')}
    ${priceF ? `<details class="facet" open><summary>${t(L, 'price')}</summary><div class="price-range"><input type="number" name="min" min="0" step="1" value="${min || ''}" placeholder="${Math.floor(priceF.min || 0)}" aria-label="${t(L, 'min')}"> – <input type="number" name="max" min="0" step="1" value="${max || ''}" placeholder="${Math.ceil(priceF.max || 0)}" aria-label="${t(L, 'max')}"><button class="btn btn-ghost btn-sm">${t(L, 'apply')}</button></div></details>` : ''}
  </aside>
  <div>
    <div class="list-head">
      <div>${bp ? `<h2>${title}</h2>` : `<h1>${title}</h1>`}<div class="muted">${r.totalCount === 1 ? t(L, 'product_1') : t(L, 'products_n', { n: r.totalCount.toLocaleString(LOCALE[L]) })}</div>
      ${r.correctedQuery ? `<div class="notice">${t(L, 'did_you_mean', { q: esc(r.correctedQuery) })}</div>` : ''}</div>
      <div class="list-tools">
        <button type="button" class="btn btn-ghost btn-sm filters-toggle" data-filters-toggle>${t(L, 'filters')}</button>
        <label class="toggle"><input type="checkbox" ${inStock ? 'checked' : ''} data-stock-toggle> ${t(L, 'in_stock_only')}</label>
        <input type="hidden" name="voorraad" value="${inStock ? '' : '0'}" data-stock-field>
        <select name="sort" data-autosubmit aria-label="${t(L, 'sort')}">${SORTS.map((x) => `<option value="${x}" ${x === sort ? 'selected' : ''}>${t(L, SORT_LABEL[x])}</option>`).join('')}</select>
      </div>
    </div>
    ${r.nodes.length ? grid(rq, r.nodes, { query: q || null, offset: (page - 1) * PAGE_SIZE }) : `<div class="empty"><h3>${t(L, 'nothing')}</h3><p>${t(L, 'nothing_t')}</p><a class="btn btn-primary" href="${BASE}/zoeken">${t(L, 'all_products')}</a></div>`}
    ${pages > 1 ? `<nav class="pager">${page > 1 ? `<a class="btn btn-ghost" href="${pageLink(page - 1)}">← ${t(L, 'prev')}</a>` : ''}<span class="muted">${t(L, 'page_x', { p: page, n: pages.toLocaleString(LOCALE[L]) })}</span>${page < pages ? `<a class="btn btn-primary" href="${pageLink(page + 1)}">${t(L, 'next')} →</a>` : ''}</nav>` : ''}
  </div>
</form>`,
  });
}

async function pageCollection(rq, params, handle) {
  const L = rq.lang;
  const page = Math.max(1, Number.parseInt(params.get('pagina'), 10) || 1);
  const sort = SORTS.includes(params.get('sort') || '') ? (params.get('sort') || '') : '';
  const d = await gql(rq, 'collection', Q.collection, { handle, sort: sort || null, first: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });
  if (!d.collection) throw new ShopError(404, 'notfound');
  const c = d.collection;
  const pages = Math.max(1, Math.ceil(c.totalCount / PAGE_SIZE));
  return layout(rq, {
    title: c.collection.title, description: c.collection.description || '', canonical: rq.path,
    body: `<div class="crumbs"><a href="${BASE}/">${t(L, 'home')}</a> / ${esc(c.collection.title)}</div>
<div class="list-head"><div><h1>${esc(c.collection.title)}</h1>${c.collection.description ? `<p class="muted">${esc(c.collection.description)}</p>` : ''}<div class="muted">${t(L, 'products_n', { n: c.totalCount.toLocaleString(LOCALE[L]) })}</div></div>
<form method="get"><select name="sort" data-autosubmit aria-label="${t(L, 'sort')}">${SORTS.map((x) => `<option value="${x}" ${x === sort ? 'selected' : ''}>${t(L, SORT_LABEL[x])}</option>`).join('')}</select></form></div>
${grid(rq, c.nodes)}
${pages > 1 ? `<nav class="pager">${page > 1 ? `<a class="btn btn-ghost" href="${url(`/collectie/${encodeURIComponent(handle)}`, { sort, pagina: page - 1 > 1 ? page - 1 : null })}">← ${t(L, 'prev')}</a>` : ''}<span class="muted">${t(L, 'page_x', { p: page, n: pages })}</span>${page < pages ? `<a class="btn btn-primary" href="${url(`/collectie/${encodeURIComponent(handle)}`, { sort, pagina: page + 1 })}">${t(L, 'next')} →</a>` : ''}</nav>` : ''}`,
  });
}

async function pageProduct(rq, params, ref) {
  const L = rq.lang;
  const sp = seoPath(rq, `/p/${encodeURIComponent(ref)}`);
  const d = await gql(rq, 'product + reviews + recommendations + seo', Q.product, { ref, language: L, seoPath: sp });
  const p = d.product;
  if (!p) throw new ShopError(404, 'notfound');
  // Blokken bij het product (product_info) gelden soms alleen voor een merk of categorie, dus die pas na het product; tegelijk met de verlanglijst.
  const cmsP = gql(rq, 'blokken + merkpagina', Q.productCms, { brand: p.brand || null, category: p.category || null, withBrand: !!p.brand }).catch(() => ({}));
  // Zoekinzichten: klik vanuit zoeken (met zoekterm en positie) of gewone weergave. Niet wachten.
  const zoek = params.get('zoek');
  gql(rq, 'trackEvents', Q.track, { events: [zoek ? { type: 'click', ref, query: zoek.slice(0, 100), position: Number(params.get('pos')) || null } : { type: 'view', ref }] }).catch(() => {});
  const canonical = productUrl(p);
  const [wish, cms] = await Promise.all([rq.token ? gql(rq, 'wishlist', Q.wishlist).catch(() => null) : null, cmsP]);
  const brandLink = cms.brandPage ? shopHref(cms.brandPage.url) : p.brand ? `${BASE}/merk/${encodeURIComponent(p.brand)}` : null;
  const onWish = !!wish?.wishlist?.refs?.includes(p.ref);
  const variants = p.variants || [];
  const first = variants.find((v) => v.inStock) || variants[0];
  const images = (p.images || []).slice(0, 8);
  const para = plain(p.description);
  const m = p.merchant;
  const rv = d.reviews;
  const added = params.get('toegevoegd') === '1';
  const minPrice = Math.min(...variants.map((v) => v.price).filter((x) => x != null));
  const jsonLd = {
    '@context': 'https://schema.org', '@type': 'Product', name: p.title, image: images.slice(0, 3), brand: p.brand ? { '@type': 'Brand', name: p.brand } : undefined,
    description: para.join(' ').slice(0, 500) || undefined, sku: first?.skuRef,
    offers: { '@type': 'AggregateOffer', priceCurrency: 'EUR', lowPrice: Number.isFinite(minPrice) ? minPrice : undefined, offerCount: variants.length, availability: variants.some((v) => v.inStock) ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock' },
    aggregateRating: rv.count ? { '@type': 'AggregateRating', ratingValue: rv.average, reviewCount: rv.count } : undefined,
  };
  const productJson = { ref: p.ref, variants: variants.map((v) => ({ id: v.skuRef, price: v.price, was: v.listPrice, stock: v.stock, inStock: v.inStock })) };
  const dist = rv.distribution || {};
  return layout(rq, {
    title: p.title, description: para[0] || `${p.brand || ''} ${p.title}`, canonical, og: { type: 'product', image: images[0] ? img(images[0], 1200) : null },
    // seo(path:) levert ook Product-JSON-LD; dan niet nog een eigen Product erbij.
    jsonLd: seoOk(d.seo) ? null : jsonLd, seo: seoHead(d.seo, sp),
    body: `
<div class="crumbs"><a href="${BASE}/">${t(L, 'home')}</a> / ${p.category ? `<a href="${catUrl(p.category)}">${esc(catName(p.category))}</a> / ` : ''}${esc(p.title)}</div>
<div class="pdp">
  <div class="gallery">
    <div class="gallery-main">${images[0] ? `<img data-main src="${esc(img(images[0], 1000))}" alt="${esc(p.title)}">` : '<div class="noimg"></div>'}</div>
    ${images.length > 1 ? `<div class="thumbs">${images.map((s, i) => `<button type="button" data-thumb="${esc(img(s, 1000))}" class="${i === 0 ? 'on' : ''}" aria-label="Foto ${i + 1}"><img loading="lazy" src="${esc(img(s, 160))}" alt=""></button>`).join('')}</div>` : ''}
  </div>
  <div class="buy">
    ${p.brand ? `<a class="pdp-brand" href="${esc(brandLink)}">${esc(p.brand)}</a>` : ''}
    <h1>${esc(p.title)}</h1>
    ${rv.count ? `<a class="pdp-rating" href="#reviews">${stars(rv.average)} <span>${Number(rv.average).toFixed(1)} · ${rv.count} ${t(L, 'reviews').toLowerCase()}</span></a>` : ''}
    <div class="pdp-price" data-price>${first ? `${first.listPrice && first.listPrice > first.price ? `<s>${money(rq, first.listPrice)}</s> ` : ''}<strong>${money(rq, first.price)}</strong>` : ''}</div>
    <form method="post" action="${BASE}/winkelwagen/toevoegen" data-add-form>
      <input type="hidden" name="ref" value="${esc(p.ref)}"><input type="hidden" name="terug" value="${esc(canonical)}">
      <input type="hidden" name="sku" value="${esc(first?.skuRef || '')}" data-sku>
      ${variants.length > 1 || first?.size ? `<div class="sizes-head"><span>${t(L, 'size')}</span><span class="muted" data-stock>${first ? stockText(rq, first) : ''}</span></div>
      <div class="sizes">${variants.map((v) => `<button type="button" data-variant="${esc(v.skuRef)}" ${v.inStock ? '' : 'disabled'} class="${v === first ? 'on' : ''}">${esc(v.size || v.color || '—')}</button>`).join('')}</div>` : ''}
      <div class="qty-row"><div class="qty"><button type="button" data-qty="-1" aria-label="−">−</button><input name="qty" data-qty-input value="1" inputmode="numeric" aria-label="${t(L, 'qty')}"><button type="button" data-qty="1" aria-label="+">+</button></div>
      <button class="btn btn-primary btn-add" ${first?.inStock ? '' : 'disabled'}>${t(L, 'add_to_cart')}</button></div>
    </form>
    ${added ? `<div class="added">${t(L, 'added')} <a href="${BASE}/winkelwagen">${t(L, 'to_cart')} →</a></div>` : ''}
    <form method="post" action="${BASE}/verlanglijst"><input type="hidden" name="ref" value="${esc(p.ref)}"><input type="hidden" name="terug" value="${esc(canonical)}">
      <button class="wish-btn ${onWish ? 'on' : ''}">${onWish ? '♥' : '♡'} ${onWish ? t(L, 'on_wishlist') : t(L, 'add_wishlist')}</button></form>
    <ul class="facts">
      ${m ? `<li>${t(L, 'sold_by', { m: esc(m.name) })}</li>` : ''}
      ${m?.shippingCost != null ? `<li>${t(L, 'shipping_line', { c: m.shippingCost ? money(rq, m.shippingCost) : t(L, 'free'), free: m.freeShippingFrom ? t(L, 'free_from', { p: money(rq, m.freeShippingFrom) }) : '' })}${m.shippingDays ? ` · ${t(L, 'days_line', { d: m.shippingDays })}` : ''}</li>` : ''}
      <li>${t(L, 'return_line', { d: rq.shell.shop.returnDays })}</li>
    </ul>
    ${cms.brandPage ? `<a class="brand-more" href="${esc(brandLink)}">${asset(cms.brandPage.logo) ? `<img src="${esc(asset(cms.brandPage.logo))}" alt="">` : ''}<span>${t(L, 'more_of', { b: esc(p.brand) })} →</span></a>` : ''}
    ${blocksHtml(cms.blocks, 'product_info')}
    ${para.length ? `<div class="desc"><h3>${t(L, 'description')}</h3>${para.slice(0, 12).map((x) => `<p>${esc(x)}</p>`).join('')}</div>` : ''}
    ${publicAttrs(p.attributes).length ? `<dl class="attrs">${publicAttrs(p.attributes).slice(0, 12).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(Array.isArray(v) ? v.join(', ') : v)}</dd>`).join('')}</dl>` : ''}
  </div>
</div>
<script type="application/json" id="product-data">${JSON.stringify(productJson).replace(/</g, '\\u003c')}</script>
${d.recommendations.boughtTogether.length ? `<section class="block"><div class="block-head"><h2>${t(L, 'bought_together')}</h2></div>${grid(rq, d.recommendations.boughtTogether.map((x) => ({ ...x, inStock: true })))}</section>` : ''}
<section class="block reviews" id="reviews"><div class="block-head"><h2>${t(L, 'reviews')}</h2></div>
  <div class="reviews-grid">
    <div>
      ${rv.count ? `<div class="rv-score"><b>${Number(rv.average).toFixed(1)}</b>${stars(rv.average)}<span class="muted">${rv.count} ${t(L, 'reviews').toLowerCase()}</span></div>
      <div class="rv-dist">${[5, 4, 3, 2, 1].map((n) => `<div><span>${n}★</span><i style="--w:${rv.count ? Math.round(((dist[n] || 0) / rv.count) * 100) : 0}%"></i><span>${dist[n] || 0}</span></div>`).join('')}</div>` : `<p class="muted">${t(L, 'no_reviews')}</p>`}
      <details class="rv-form"><summary class="btn btn-ghost">${t(L, 'write_review')}</summary>
        <form method="post" action="${BASE}/review">
          <input type="hidden" name="ref" value="${esc(p.ref)}"><input type="hidden" name="terug" value="${esc(canonical)}">
          <fieldset class="rate"><legend>${t(L, 'stars')}</legend>${[5, 4, 3, 2, 1].map((n) => `<input type="radio" id="r${n}" name="rating" value="${n}" ${n === 5 ? 'checked' : ''}><label for="r${n}" title="${n}">★</label>`).join('')}</fieldset>
          <label>${t(L, 'title')}<input name="title" maxlength="120"></label>
          <label>${t(L, 'your_review')}<textarea name="body" rows="4" maxlength="3000"></textarea></label>
          ${rq.header?.customer ? '' : `<div class="row2"><label>${t(L, 'name')}<input name="name" required maxlength="60"></label><label>${t(L, 'email')}<input type="email" name="email" required></label></div>`}
          <button class="btn btn-primary">${t(L, 'send')}</button>
        </form></details>
    </div>
    <div class="rv-list">${rv.reviews.slice(0, 8).map((r) => `<article class="rv"><div>${stars(r.rating)} ${r.verified ? `<span class="verified">✓ ${t(L, 'verified')}</span>` : ''}</div>
      ${r.title ? `<b>${esc(r.title)}</b>` : ''}${r.body ? `<p>${esc(r.body)}</p>` : ''}<div class="muted small">${esc(r.name || '')} · ${date(rq, r.createdAt)}</div>
      ${r.reply ? `<div class="rv-reply"><b>${t(L, 'reply_shop')}</b><p>${esc(r.reply)}</p></div>` : ''}</article>`).join('')}</div>
  </div>
</section>
${d.recommendations.similar.length ? `<section class="block"><div class="block-head"><h2>${t(L, 'similar')}</h2>${brandLink ? `<a href="${esc(brandLink)}">${t(L, 'more_of', { b: esc(p.brand) })} →</a>` : ''}</div>${grid(rq, d.recommendations.similar.slice(0, 8))}</section>` : ''}`,
  });
}
function stockText(rq, v) {
  if (!v.inStock) return t(rq.lang, 'sold_out');
  if (v.stock != null && v.stock <= 3) return t(rq.lang, 'last_n', { n: v.stock });
  return t(rq.lang, 'in_stock');
}

async function pageBrands(rq) {
  const L = rq.lang;
  const byLetter = new Map();
  for (const b of [...rq.shell.facets.brands].sort((a, c) => a.value.localeCompare(c.value, 'nl'))) {
    const l = /[a-z]/i.test(b.value[0]) ? b.value[0].toUpperCase() : '#';
    if (!byLetter.has(l)) byLetter.set(l, []);
    byLetter.get(l).push(b);
  }
  return layout(rq, {
    title: t(L, 'brands'), canonical: `${BASE}/merken`,
    body: `<div class="crumbs"><a href="${BASE}/">${t(L, 'home')}</a> / ${t(L, 'brands')}</div><h1>${t(L, 'brands')}</h1>
<div class="brands">${[...byLetter.entries()].map(([l, list]) => `<div><h3>${l}</h3>${list.map((b) => `<a href="${BASE}/merk/${encodeURIComponent(b.value)}">${esc(b.value)} <span>${b.products}</span></a>`).join('')}</div>`).join('')}</div>`,
  });
}

// ---------------------------------------------------------------- winkelwagen en afrekenen

async function currentLines(rq) {
  if (!rq.cartId) return null;
  const d = await gql(rq, 'cart (regels)', Q.cartLines, { id: rq.cartId }).catch(() => null);
  if (!d?.cart || d.cart.checkedOut) return null;
  // cart.lines = de regels zoals opgeslagen (een bundel is één regel); quote.parts.lines toont de artikelen los.
  return d.cart.lines.map((l) => ({ ref: l.ref, skuRef: l.skuRef, quantity: l.quantity }));
}
async function saveLines(rq, lines) {
  if (rq.cartId) {
    const d = await gql(rq, 'cartUpdate', Q.cartUpdate, { id: rq.cartId, input: { lines } });
    const r = d.cartUpdate;
    if (r.cart) return r;
    if (!r.userErrors.some((e) => e.code === 'checked_out' || e.code === 'not_found')) return r;
  }
  const d = await gql(rq, 'cartCreate', Q.cartCreate, { input: { lines, country: 'NL' } });
  if (d.cartCreate.cart) { rq.cartId = d.cartCreate.cart.id; setCookie(rq, COOKIE.cart, rq.cartId, 30 * 86400); }
  return d.cartCreate;
}

async function addToCart(rq, form) {
  const ref = String(form.ref || ''); const sku = String(form.sku || '');
  const qty = Math.max(1, Math.min(20, Number.parseInt(form.qty, 10) || 1));
  if (!ref || !sku) return { back: form.terug, err: t(rq.lang, 'choose_size') };
  const lines = (await currentLines(rq)) || [];
  const isBundle = ref.startsWith('bundle~');
  const same = lines.find((l) => l.ref === ref && l.skuRef === sku);
  if (same && !isBundle) same.quantity = Math.min(20, same.quantity + qty);
  else lines.push({ ref, skuRef: sku, quantity: qty });
  const r = await saveLines(rq, lines.map(stripBundle));
  if (userErr(r)) return { back: form.terug, err: userErr(r) };
  gql(rq, 'trackEvents', Q.track, { events: [{ type: 'cart', ref }] }).catch(() => {});
  return { back: form.terug, ok: true };
}
const stripBundle = (l) => ({ ref: l.ref, skuRef: l.skuRef, quantity: l.quantity });

async function pageCart(rq) {
  const L = rq.lang;
  const d = rq.cartId ? await gql(rq, 'cart + blokken', Q.cart, { id: rq.cartId }).catch(() => null) : null;
  const cart = d?.cart && !d.cart.checkedOut ? d.cart : null;
  const qv = cart?.quote;
  if (!cart || !qv.parts.length) {
    return layout(rq, { title: t(L, 'cart'), noindex: true, body: `<h1>${t(L, 'cart')}</h1><div class="empty"><h3>${t(L, 'cart_empty')}</h3><p>${t(L, 'cart_empty_t')}</p><a class="btn btn-primary" href="${BASE}/zoeken">${t(L, 'to_products')}</a></div>` });
  }
  // Wijzigen gaat per opgeslagen regel (cart.lines); een bundel is daar één regel met al zijn artikelen.
  const stored = cart.lines;
  const shownBundle = new Set();
  const lineHtml = (l) => {
    const bundleRef = l.bundle ? stored.find((x) => x.ref.startsWith('bundle~'))?.ref : null;
    const i = l.bundle ? stored.findIndex((x) => x.ref === bundleRef) : stored.findIndex((x) => x.ref === l.ref && x.skuRef === l.skuRef);
    const editable = i >= 0 && !(l.bundle && shownBundle.has(i));
    if (l.bundle) shownBundle.add(i);
    return `<div class="cart-line">
      <div class="cl-info"><a class="cl-title" href="${l.ref.startsWith('bundle~') ? `${BASE}/` : productUrl({ ref: l.ref, title: l.title })}">${esc(l.title)}</a>
        <div class="muted small">${esc(l.brand || '')}${l.size ? ` · ${t(L, 'size')} ${esc(l.size)}` : ''}${l.priceRule ? ` · <span class="tag">${esc(l.priceRule.name)} −${l.priceRule.pct}%</span>` : ''}${l.bundle ? ` · <span class="tag">${esc(typeof l.bundle === 'string' ? l.bundle : l.bundle.title || t(L, 'bundles'))}</span>` : ''}</div>
        ${editable ? `<form method="post" action="${BASE}/winkelwagen/wijzig" class="qty qty-sm"><input type="hidden" name="i" value="${i}">
          <button name="qty" value="${stored[i].quantity - 1}" aria-label="−">−</button><span>${stored[i].quantity}</span><button name="qty" value="${stored[i].quantity + 1}" aria-label="+">+</button></form>` : `<div class="muted small">${l.quantity}×</div>`}</div>
      <div class="cl-price">${l.listPrice && l.listPrice > l.price ? `<s class="muted small">${money(rq, l.listPrice * l.quantity)}</s>` : ''}<strong>${money(rq, l.total)}</strong>
        ${editable ? `<form method="post" action="${BASE}/winkelwagen/wijzig"><input type="hidden" name="i" value="${i}"><button class="link" name="qty" value="0">${t(L, 'remove')}</button></form>` : ''}</div>
    </div>`;
  };
  return layout(rq, {
    title: t(L, 'cart'), noindex: true,
    body: `<h1>${t(L, 'cart')}</h1>
${blocksHtml(d.blocks, 'cart')}
${cart.unavailable.length ? `<div class="flash flash-err">${t(L, 'unavailable', { n: cart.unavailable.length })}</div>` : ''}
<div class="cart">
  <div>
    <p class="muted small">${t(L, 'per_merchant')}</p>
    ${qv.parts.map((part) => `<section class="cart-part"><div class="part-head"><b>${esc(part.merchant?.name || rq.shell.shop.name)}</b><span class="muted small">${esc(part.shippingName || '')}${part.shippingDays ? ` · ${esc(part.shippingDays)}` : ''} · ${part.shipping ? money(rq, part.shipping) : t(L, 'free')}</span></div>
      ${part.lines.map(lineHtml).join('')}</section>`).join('')}
  </div>
  <aside class="summary">
    <div class="sum-row"><span>${t(L, 'subtotal')}</span><span>${money(rq, qv.subtotal)}</span></div>
    ${qv.discount ? `<div class="sum-row sum-disc"><span>${t(L, 'discount')}${cart.voucher?.ok ? ` (${esc(cart.voucher.code)})` : ''}</span><span>−${money(rq, qv.discount)}</span></div>` : ''}
    <div class="sum-row"><span>${t(L, 'shipping')}</span><span>${qv.shipping ? money(rq, qv.shipping) : t(L, 'free')}</span></div>
    ${qv.giftApplied ? `<div class="sum-row sum-disc"><span>${t(L, 'gift_applied')}</span><span>−${money(rq, qv.giftApplied)}</span></div>` : ''}
    <div class="sum-row total"><span>${qv.giftApplied ? t(L, 'amount_due') : t(L, 'total')}</span><span>${money(rq, qv.giftApplied ? qv.amountDue : qv.total)}</span></div>
    <div class="muted small">${t(L, 'vat_incl')}: ${money(rq, qv.vat)}</div>
    ${cart.voucher?.ok ? `<div class="voucher-ok">✓ ${esc(cart.voucher.code)}${cart.voucher.description ? ` · ${esc(cart.voucher.description)}` : ''}</div>` : ''}
    ${cart.voucher && !cart.voucher.ok && cart.voucher.reason ? `<div class="voucher-bad">${esc(cart.voucher.code || '')}: ${esc(cart.voucher.reason)}</div>` : ''}
    ${cart.voucher?.rejected?.reason ? `<div class="voucher-bad">${esc(cart.voucher.rejected.code || '')}: ${esc(cart.voucher.rejected.reason)}</div>` : ''}
    <form method="post" action="${BASE}/winkelwagen/code" class="inline-form"><input name="code" placeholder="${t(L, 'discount_code')}" aria-label="${t(L, 'discount_code')}"><button class="btn btn-ghost btn-sm">${t(L, 'use')}</button></form>
    <div class="muted small">${t(L, 'try_codes')}</div>
    <form method="post" action="${BASE}/winkelwagen/cadeaubon" class="inline-form"><input name="code" placeholder="${t(L, 'gift_card')}" aria-label="${t(L, 'gift_card')}"><button class="btn btn-ghost btn-sm">${t(L, 'use')}</button></form>
    <a class="btn btn-primary btn-block" href="${BASE}/afrekenen">${t(L, 'checkout')}</a>
  </aside>
</div>`,
  });
}

async function changeLine(rq, form) {
  const lines = (await currentLines(rq)) || [];
  const i = Number.parseInt(form.i, 10);
  const qty = Number.parseInt(form.qty, 10);
  if (!(i >= 0 && i < lines.length)) return;
  if (!(qty > 0)) lines.splice(i, 1); else lines[i].quantity = Math.min(20, qty);
  const r = await saveLines(rq, lines);
  if (userErr(r)) flash(rq, userErr(r), 'err');
}

async function pageCheckout(rq, { error = null, form = null } = {}) {
  const L = rq.lang;
  const s = rq.shell;
  const d = rq.cartId ? await gql(rq, 'cart + blokken', Q.cart, { id: rq.cartId, placement: 'checkout' }).catch(() => null) : null;
  const cart = d?.cart && !d.cart.checkedOut ? d.cart : null;
  if (!cart?.quote.parts.length) return { redirect: `${BASE}/winkelwagen` };
  let me = null;
  if (rq.token && !form) me = (await gql(rq, 'customer', Q.customer).catch(() => null))?.customer || null;
  const a = me?.addresses?.[0] || {};
  const f = form || { email: me?.email, firstName: me?.firstName || a.firstName, lastName: me?.lastName || a.lastName, street: a.street, houseNr: a.houseNr, houseNrExt: a.houseNrExt, postcode: a.postcode, city: a.city, country: a.country || 'NL', phone: me?.phone };
  const v = (k) => esc(f?.[k] || '');
  const names = new Intl.DisplayNames([LOCALE[L]], { type: 'region' });
  const countries = (s.countries.countries || ['NL']).filter((c) => /^[A-Z]{2}$/.test(c));
  const qv = cart.quote;
  return {
    html: layout(rq, {
      title: t(L, 'checkout'), noindex: true,
      body: `<h1>${t(L, 'checkout')}</h1>
<form class="checkout" method="post" action="${BASE}/afrekenen">
  <div class="co-form">
    ${error ? `<div class="flash flash-err">${esc(error)}</div>` : ''}
    ${blocksHtml(d.blocks, 'checkout')}
    ${s.shop.payments.test ? `<div class="demo-note">${t(L, 'demo_pay')}</div>` : ''}
    ${rq.token ? '' : `<p class="muted">${t(L, 'login_faster', { u: url('/account/inloggen', { terug: `${BASE}/afrekenen` }) })}</p>`}
    <h3>${t(L, 'contact')}</h3>
    <label>${t(L, 'email')}<input type="email" name="email" required value="${v('email')}" autocomplete="email"></label>
    <h3>${t(L, 'delivery_address')}</h3>
    <div class="row2"><label>${t(L, 'first_name')}<input name="firstName" value="${v('firstName')}" autocomplete="given-name"></label><label>${t(L, 'last_name')}<input name="lastName" required value="${v('lastName')}" autocomplete="family-name"></label></div>
    <div class="row3"><label class="span2">${t(L, 'street')}<input name="street" required value="${v('street')}" autocomplete="address-line1"></label><label>${t(L, 'house_nr')}<input name="houseNr" required value="${v('houseNr')}"></label><label>${t(L, 'addition')}<input name="houseNrExt" value="${v('houseNrExt')}"></label></div>
    <div class="row2"><label>${t(L, 'postcode')}<input name="postcode" required value="${v('postcode')}" autocomplete="postal-code"></label><label>${t(L, 'city')}<input name="city" required value="${v('city')}" autocomplete="address-level2"></label></div>
    <div class="row2"><label>${t(L, 'country')}<select name="country">${countries.map((c) => `<option value="${c}" ${(f.country || 'NL') === c ? 'selected' : ''}>${esc(names.of(c) || c)}</option>`).join('')}</select></label><label>${t(L, 'phone')}<input name="phone" value="${v('phone')}" autocomplete="tel"></label></div>
    <label>${t(L, 'note')}<input name="note" maxlength="500" value="${v('note')}"></label>
    ${s.shop.terms?.termsUrl ? `<label class="check"><input type="checkbox" name="terms" value="1" ${s.shop.terms.requireAccept ? 'required' : ''} ${f.terms ? 'checked' : ''}> <span>${t(L, 'accept_terms', { u: esc(s.shop.terms.termsUrl) })}</span></label>` : ''}
  </div>
  <aside class="summary">
    <h3>${t(L, 'your_order')}</h3>
    ${qv.parts.map((p) => `<div class="co-part"><div class="muted small">${esc(p.merchant?.name || s.shop.name)}</div>${p.lines.map((l) => `<div class="co-line"><span>${l.quantity}× ${esc(l.title)}${l.size ? ` <span class="muted">(${esc(l.size)})</span>` : ''}</span><span>${money(rq, l.total)}</span></div>`).join('')}</div>`).join('')}
    <div class="sum-row"><span>${t(L, 'subtotal')}</span><span>${money(rq, qv.subtotal)}</span></div>
    ${qv.discount ? `<div class="sum-row sum-disc"><span>${t(L, 'discount')}</span><span>−${money(rq, qv.discount)}</span></div>` : ''}
    <div class="sum-row"><span>${t(L, 'shipping')} (${esc(cart.country)})</span><span>${qv.shipping ? money(rq, qv.shipping) : t(L, 'free')}</span></div>
    ${qv.giftApplied ? `<div class="sum-row sum-disc"><span>${t(L, 'gift_applied')}</span><span>−${money(rq, qv.giftApplied)}</span></div>` : ''}
    <div class="sum-row total"><span>${t(L, 'total')}</span><span>${money(rq, qv.giftApplied ? qv.amountDue : qv.total)}</span></div>
    <button class="btn btn-primary btn-block">${t(L, 'order_pay')}</button>
  </aside>
</form>`,
    }),
  };
}

async function submitCheckout(rq, form) {
  if (!rq.cartId) return { redirect: `${BASE}/winkelwagen` };
  const country = /^[A-Z]{2}$/.test(form.country || '') ? form.country : 'NL';
  // Land eerst in de winkelwagen, zodat verzendkosten en btw kloppen.
  await gql(rq, 'cartUpdate (land)', Q.cartUpdate, { id: rq.cartId, input: { country, email: form.email || null } }).catch(() => null);
  const address = { firstName: form.firstName || null, lastName: form.lastName || null, street: form.street || '', houseNr: form.houseNr || null, houseNrExt: form.houseNrExt || null, postcode: form.postcode || null, city: form.city || '', country, phone: form.phone || null };
  const d = await gql(rq, 'checkoutStart', Q.checkoutStart, {
    cartId: rq.cartId,
    input: { email: form.email || '', firstName: form.firstName || null, lastName: form.lastName || null, phone: form.phone || null, shippingAddress: address, acceptTerms: form.terms === '1', returnUrl: `${ORIGIN}${BASE}/bedankt`, note: form.note || null },
  });
  const r = d.checkoutStart;
  if (userErr(r)) return { error: userErr(r) };
  setCookie(rq, COOKIE.cart, '', 0);
  return { redirect: r.paymentUrl };
}

async function pageThanks(rq, params) {
  const L = rq.lang;
  const id = String(params.get('checkout') || '');
  const d = /^[0-9a-f-]{36}$/i.test(id) ? await gql(rq, 'checkout', Q.checkout, { id }).catch(() => null) : null;
  const c = d?.checkout;
  if (!c) throw new ShopError(404, 'notfound');
  const paid = c.status === 'paid' || c.paymentStatus === 'paid';
  const failed = ['failed', 'canceled', 'expired'].includes(c.paymentStatus) || c.status === 'failed';
  return layout(rq, {
    title: t(L, 'thanks'), noindex: true,
    body: `<div class="thanks">${paid ? `<div class="thanks-icon">✓</div><h1>${t(L, 'thanks')}</h1><p>${t(L, 'thanks_t', { n: esc(c.orderNumber || ''), e: esc(c.email || '') })}</p>
      <p><a class="btn btn-primary" href="${rq.token ? `${BASE}/account/bestelling/${encodeURIComponent(c.orderNumber || '')}` : `${BASE}/bestelling`}">${t(L, 'view_order')}</a> <a class="btn btn-ghost" href="${BASE}/">${t(L, 'to_shop')}</a></p>`
      : failed ? `<h1>${t(L, 'pay_failed')}</h1><p><a class="btn btn-primary" href="${BASE}/winkelwagen">${t(L, 'try_again')}</a></p>`
        : `<h1>${t(L, 'pay_pending')}</h1><p class="muted">${money(rq, c.total)}</p><script>setTimeout(()=>location.reload(),4000)</script>`}</div>`,
  });
}

// ---------------------------------------------------------------- account

async function pageLogin(rq, params, { error = null, form = {} } = {}) {
  const L = rq.lang;
  const back = safeBack(params.get('terug')) || `${BASE}/account`;
  return layout(rq, {
    title: t(L, 'login_title'), noindex: true,
    body: `<div class="auth">
  <section><h1>${t(L, 'login_title')}</h1>${error ? `<div class="flash flash-err">${esc(error)}</div>` : ''}
    <form method="post" action="${BASE}/account/inloggen"><input type="hidden" name="terug" value="${esc(back)}">
      <label>${t(L, 'email')}<input type="email" name="email" required autocomplete="email" value="${esc(form.email || '')}"></label>
      <label>${t(L, 'password')}<input type="password" name="password" required autocomplete="current-password"></label>
      <button class="btn btn-primary btn-block">${t(L, 'login_title')}</button></form>
    <a class="small" href="${BASE}/account/wachtwoord-vergeten">${t(L, 'forgot')}</a></section>
  <section><h2>${t(L, 'register_title')}</h2>
    <form method="post" action="${BASE}/account/registreren"><input type="hidden" name="terug" value="${esc(back)}">
      <div class="row2"><label>${t(L, 'first_name')}<input name="firstName" autocomplete="given-name"></label><label>${t(L, 'last_name')}<input name="lastName" autocomplete="family-name"></label></div>
      <label>${t(L, 'email')}<input type="email" name="email" required autocomplete="email"></label>
      <label>${t(L, 'password')} <span class="muted">(${t(L, 'password_hint')})</span><input type="password" name="password" required minlength="10" autocomplete="new-password"></label>
      <label class="check"><input type="checkbox" name="optin" value="1"> <span>${t(L, 'newsletter_opt')}</span></label>
      <button class="btn btn-ghost btn-block">${t(L, 'register_title')}</button></form></section>
</div>`,
  });
}
const safeBack = (v) => (typeof v === 'string' && v.startsWith(`${BASE}/`) && !v.startsWith('//') && !/[\r\n]/.test(v) ? v : null);
function loginAs(rq, token) { rq.token = token; setCookie(rq, COOKIE.tok, token, 30 * 86400); }

async function pageAccount(rq) {
  const L = rq.lang;
  if (!rq.token) return { redirect: url('/account/inloggen', { terug: `${BASE}/account` }) };
  const d = await gql(rq, 'customer + customerOrders', Q.customer);
  if (!d.customer) { setCookie(rq, COOKIE.tok, '', 0); return { redirect: `${BASE}/account/inloggen` }; }
  const c = d.customer;
  const a = c.addresses?.[0] || {};
  const v = (x) => esc(x || '');
  const names = new Intl.DisplayNames([LOCALE[L]], { type: 'region' });
  return {
    html: layout(rq, {
      title: t(L, 'my_account'), noindex: true,
      body: `<div class="acc-head"><h1>${t(L, 'my_account')}</h1><form method="post" action="${BASE}/account/uitloggen"><button class="btn btn-ghost btn-sm">${t(L, 'logout')}</button></form></div>
<div class="account">
  <section><h2>${t(L, 'my_orders')}</h2>
    ${d.customerOrders.length ? `<div class="orders">${d.customerOrders.map((o) => `<a class="order-row" href="${BASE}/account/bestelling/${encodeURIComponent(o.number)}"><b>#${esc(o.number)}</b><span>${date(rq, o.placedAt)}</span><span class="tag">${esc(o.status)}</span><strong>${money(rq, o.total)}</strong></a>`).join('')}</div>` : `<p class="muted">${t(L, 'no_orders')}</p>`}
    <p><a href="${BASE}/verlanglijst">♡ ${t(L, 'wishlist')} →</a></p>
  </section>
  <section><h2>${t(L, 'details')}</h2>
    <form method="post" action="${BASE}/account" class="co-form">
      <div class="row2"><label>${t(L, 'first_name')}<input name="firstName" value="${v(c.firstName)}"></label><label>${t(L, 'last_name')}<input name="lastName" value="${v(c.lastName)}"></label></div>
      <label>${t(L, 'email')}<input value="${v(c.email)}" disabled></label>
      <label>${t(L, 'phone')}<input name="phone" value="${v(c.phone)}"></label>
      <h3>${t(L, 'address')}</h3>
      <div class="row3"><label class="span2">${t(L, 'street')}<input name="street" value="${v(a.street)}"></label><label>${t(L, 'house_nr')}<input name="houseNr" value="${v(a.houseNr)}"></label><label>${t(L, 'addition')}<input name="houseNrExt" value="${v(a.houseNrExt)}"></label></div>
      <div class="row2"><label>${t(L, 'postcode')}<input name="postcode" value="${v(a.postcode)}"></label><label>${t(L, 'city')}<input name="city" value="${v(a.city)}"></label></div>
      <label>${t(L, 'country')}<select name="country">${['NL', 'BE', 'DE', 'FR', 'ES'].map((x) => `<option value="${x}" ${(a.country || 'NL') === x ? 'selected' : ''}>${esc(names.of(x))}</option>`).join('')}</select></label>
      <label class="check"><input type="checkbox" name="optin" value="1" ${c.marketingOptIn ? 'checked' : ''}> <span>${t(L, 'newsletter_opt')}</span></label>
      <button class="btn btn-primary">${t(L, 'save')}</button>
    </form>
  </section>
</div>`,
    }),
  };
}

async function saveAccount(rq, form) {
  if (!rq.token) return;
  const input = { firstName: form.firstName || null, lastName: form.lastName || null, phone: form.phone || null, marketingOptIn: form.optin === '1' };
  if (form.street && form.city) input.addresses = [{ label: 'Thuis', firstName: form.firstName || null, lastName: form.lastName || null, street: form.street, houseNr: form.houseNr || null, houseNrExt: form.houseNrExt || null, postcode: form.postcode || null, city: form.city, country: form.country || 'NL' }];
  const d = await gql(rq, 'customerUpdate', Q.customerUpdate, { input });
  const e = userErr(d.customerUpdate);
  flash(rq, e || t(rq.lang, 'saved'), e ? 'err' : 'ok');
}

function orderView(rq, o, { guestEmail = null } = {}) {
  const L = rq.lang;
  const actionBase = guestEmail ? `${BASE}/bestelling/${encodeURIComponent(o.number)}` : `${BASE}/account/bestelling/${encodeURIComponent(o.number)}`;
  const hidden = guestEmail ? `<input type="hidden" name="email" value="${esc(guestEmail)}">` : '';
  const canCancel = o.status !== 'canceled' && o.shipments.every((s) => s.status === 'new');
  return `<div class="crumbs"><a href="${BASE}/">${t(L, 'home')}</a> / ${guestEmail ? t(L, 'order_status') : `<a href="${BASE}/account">${t(L, 'my_account')}</a>`} / #${esc(o.number)}</div>
<div class="acc-head"><h1>${t(L, 'order')} #${esc(o.number)}</h1><span class="tag">${esc(o.status)}</span></div>
<div class="account">
  <section>
    <div class="muted">${t(L, 'placed')}: ${date(rq, o.placedAt)} · ${esc(o.paymentStatus || '')}</div>
    <h3>${t(L, 'items')}</h3>
    ${o.items.map((i) => `<div class="co-line"><span>${i.quantity}× ${esc(i.title)}</span><span>${money(rq, i.total)}</span></div>`).join('')}
    <div class="sum-row"><span>${t(L, 'shipping')}</span><span>${money(rq, o.shipping)}</span></div>
    ${o.discount ? `<div class="sum-row sum-disc"><span>${t(L, 'discount')}</span><span>−${money(rq, o.discount)}</span></div>` : ''}
    <div class="sum-row total"><span>${t(L, 'total')}</span><span>${money(rq, o.total)}</span></div>
    <h3>${t(L, 'shipments')}</h3>
    ${o.shipments.map((s) => `<div class="ship"><b>${esc(s.merchant || '')}</b> <span class="tag">${esc(s.status)}</span> ${s.trackingUrl ? `<a href="${esc(s.trackingUrl)}" target="_blank" rel="noopener">${t(L, 'track')} →</a>` : s.trackingCode ? `<span class="muted">${esc(s.carrier || '')} ${esc(s.trackingCode)}</span>` : ''}</div>`).join('')}
    ${o.invoices.length ? `<h3>${t(L, 'invoices')}</h3>${o.invoices.map((i) => `<div class="muted">${esc(i.number)} · ${money(rq, i.total)}</div>`).join('')}` : ''}
    <div class="btn-row">
      <form method="post" action="${actionBase}/opnieuw">${hidden}<button class="btn btn-ghost">${t(L, 'reorder')}</button></form>
      ${canCancel ? `<form method="post" action="${actionBase}/annuleren" data-confirm="${t(L, 'cancel_order')}?">${hidden}<button class="btn btn-ghost">${t(L, 'cancel_order')}</button></form>` : ''}
    </div>
  </section>
  ${o.status !== 'canceled' ? `<section><h2>${t(L, 'return_title')}</h2>
    <form method="post" action="${actionBase}/retour" class="co-form">${hidden}
      ${o.items.map((i, n) => `<label class="ret-line"><span>${esc(i.title)}</span><select name="q${n}"><option value="0">0</option>${Array.from({ length: i.quantity }, (_x, k) => `<option value="${k + 1}">${k + 1}</option>`).join('')}</select></label>`).join('')}
      <label>${t(L, 'reason')}<select name="reason" required>${Object.entries(t(L, 'reasons')).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
      <label>${t(L, 'comment')}<textarea name="comment" rows="3" maxlength="1000"></textarea></label>
      <button class="btn btn-primary">${t(L, 'request_return')}</button>
    </form></section>` : ''}
</div>`;
}

async function pageOrder(rq, number) {
  if (!rq.token) return { redirect: url('/account/inloggen', { terug: `${BASE}/account/bestelling/${encodeURIComponent(number)}` }) };
  const d = await gql(rq, 'order', Q.order, { number });
  if (!d.order) throw new ShopError(404, 'notfound');
  return { html: layout(rq, { title: `#${number}`, noindex: true, body: orderView(rq, d.order) }) };
}

async function orderAction(rq, number, action, form) {
  const email = rq.token && !form.email ? null : (form.email || null);
  if (action === 'retour') {
    const d = await gql(rq, 'order', Q.order, { number, email });
    const lines = (d.order?.items || []).map((_i, n) => ({ index: n, quantity: Number.parseInt(form[`q${n}`], 10) || 0 })).filter((l) => l.quantity > 0);
    const r = (await gql(rq, 'returnRequest', Q.returnRequest, { input: { number, email, lines, reason: form.reason || 'anders', comment: form.comment || null } })).returnRequest;
    flash(rq, userErr(r) || r.message, userErr(r) ? 'err' : 'ok');
  } else if (action === 'annuleren') {
    const r = (await gql(rq, 'orderCancel', Q.orderCancel, { number, email })).orderCancel;
    flash(rq, userErr(r) || r.message, userErr(r) ? 'err' : 'ok');
  } else if (action === 'opnieuw') {
    const r = (await gql(rq, 'orderReorder', Q.orderReorder, { number, email })).orderReorder;
    if (r.cart) { rq.cartId = r.cart.id; setCookie(rq, COOKIE.cart, r.cart.id, 30 * 86400); return `${BASE}/winkelwagen`; }
    flash(rq, userErr(r), 'err');
  }
  return null;
}

async function pageGuestOrder(rq, form = null) {
  const L = rq.lang;
  let found = null; let err = null;
  if (form?.number && form?.email) {
    const d = await gql(rq, 'order (gast)', Q.order, { number: String(form.number).replace(/^#/, '').trim(), email: form.email.trim() }).catch((e) => ({ order: null, e }));
    found = d.order; if (!found) err = t(L, 'not_found');
  }
  return layout(rq, {
    title: t(L, 'order_status'), noindex: true,
    body: found ? orderView(rq, found, { guestEmail: form.email.trim() }) : `<div class="auth one"><section><h1>${t(L, 'guest_lookup')}</h1><p class="muted">${t(L, 'guest_lookup_t')}</p>${err ? `<div class="flash flash-err">${esc(err)}</div>` : ''}
<form method="post" action="${BASE}/bestelling"><label>${t(L, 'order_number')}<input name="number" required inputmode="numeric" value="${esc(form?.number || '')}"></label><label>${t(L, 'email')}<input type="email" name="email" required value="${esc(form?.email || '')}"></label><button class="btn btn-primary btn-block">${t(L, 'find')}</button></form></section></div>`,
  });
}

async function pageWishlist(rq) {
  const L = rq.lang;
  if (!rq.token) return layout(rq, { title: t(L, 'wishlist'), noindex: true, body: `<h1>${t(L, 'wishlist')}</h1><div class="empty"><p>${t(L, 'wishlist_login')}</p><a class="btn btn-primary" href="${url('/account/inloggen', { terug: `${BASE}/verlanglijst` })}">${t(L, 'login')}</a></div>` });
  const d = await gql(rq, 'wishlist', Q.wishlist);
  const items = d.wishlist?.items || [];
  return layout(rq, {
    title: t(L, 'wishlist'), noindex: true,
    body: `<h1>${t(L, 'wishlist')}</h1>${items.length ? grid(rq, items.map((i) => ({ ...i, inStock: i.inStock !== false }))) : `<div class="empty"><p>${t(L, 'wishlist_empty')}</p><a class="btn btn-primary" href="${BASE}/zoeken">${t(L, 'to_products')}</a></div>`}`,
  });
}
async function toggleWishlist(rq, form) {
  if (!rq.token) return url('/account/inloggen', { terug: safeBack(form.terug) || `${BASE}/verlanglijst` });
  const d = await gql(rq, 'wishlist', Q.wishlist);
  const refs = new Set(d.wishlist?.refs || []);
  if (refs.has(form.ref)) refs.delete(form.ref); else refs.add(form.ref);
  await gql(rq, 'wishlistSet', Q.wishlistSet, { refs: [...refs] });
  return safeBack(form.terug) || `${BASE}/verlanglijst`;
}

// ---------------------------------------------------------------- CMS

/**
 * Informatiepagina, blogbericht of landingspagina: één aanroep voor pagina + producten (gebladerd) + seo(path:).
 * Deals en merkpagina's hebben een eigen adres (/deal/…, /merk/…): daarheen doorsturen.
 */
async function pageCms(rq, params, slug, { blog = false } = {}) {
  const L = rq.lang;
  const { page, sort } = listParams(params);
  const sp = seoPath(rq, `/pagina/${encodeURIComponent(slug)}`);
  const d = await gql(rq, 'page + producten + seo', Q.page, { slug, seoPath: sp, first: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE, sort: sort || null, language: L });
  const p = d.page;
  if (!p || (blog && p.kind !== 'blog')) throw new ShopError(404, 'notfound');
  if (p.kind === 'deal' || p.kind === 'brand') return { redirect: shopHref(p.url) || `${BASE}/` };
  const here = blog ? `${BASE}/blog/${encodeURIComponent(p.slug)}` : `${BASE}/pagina/${encodeURIComponent(p.slug)}`;
  const data = await sectionData(rq, p.sections);
  const landing = p.kind === 'landing';
  return layout(rq, {
    title: p.seoTitle || p.title, description: p.seoDescription || p.excerpt || '', canonical: here, noindex: page > 1 || !!sort,
    og: { type: 'article', image: asset(p.image) || null }, seo: seoHead(d.seo, sp),
    body: `<div class="crumbs"><a href="${BASE}/">${t(L, 'home')}</a> / ${blog ? `<a href="${BASE}/blog">${t(L, 'blog')}</a> / ` : ''}${esc(p.title)}</div>
<article class="${landing ? 'landing' : 'prose'}">${asset(p.image) ? `<img class="prose-hero" src="${esc(asset(p.image))}" alt="">` : ''}<h1>${esc(p.title)}</h1>
${p.publishedAt && blog ? `<div class="muted">${date(rq, p.publishedAt)}</div>` : ''}
${p.bodyHtml ? `<div class="cms-body${landing ? ' prose' : ''}">${cmsHtml(p.bodyHtml)}</div>` : ''}</article>
${sectionsHtml(rq, p.sections, data)}
${pageProductsHtml(rq, p, { here, page, sort, heading: p.productsTitle || t(L, 'products') })}`,
  });
}

/** Special deal: badge, aftelklok, kortingscode, voorwaarden, tekst, secties en de dealproducten. */
async function pageDeal(rq, params, slug) {
  const L = rq.lang;
  const { page, sort } = listParams(params);
  const sp = seoPath(rq, `/deal/${encodeURIComponent(slug)}`);
  const d = await gql(rq, 'deal + producten + seo', Q.deal, { slug, seoPath: sp, first: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE, sort: sort || null, language: L });
  const p = d.deal;
  // Afgelopen deals geeft de API niet meer terug: een nette melding met de lopende deals (404, niet indexeren).
  if (!p) return { status: 404, html: layout(rq, { title: t(L, 'deal_ended'), noindex: true, body: dealGone(rq) }) };
  const dl = p.deal || {};
  const ended = !dl.active && dl.secondsToStart == null;
  const here = `${BASE}/deal/${encodeURIComponent(p.slug)}`;
  const data = ended ? {} : await sectionData(rq, p.sections);
  return layout(rq, {
    title: p.seoTitle || p.title, description: p.seoDescription || p.excerpt || '', canonical: here, noindex: ended || page > 1 || !!sort,
    og: { image: asset(p.image) || null }, seo: ended ? null : seoHead(d.seo, sp),
    body: `<div class="crumbs"><a href="${BASE}/">${t(L, 'home')}</a> / <a href="${BASE}/deals">${t(L, 'deals')}</a> / ${esc(p.title)}</div>
<section class="deal-head ${dl.active ? '' : 'upcoming'}">
  ${asset(p.image) ? `<img src="${esc(asset(p.image))}" alt="">` : ''}
  <div>
    ${dl.badge ? `<span class="badge deal-badge">${esc(dl.badge)}</span>` : ''}${!dl.active && !ended ? `<span class="badge badge-soft">${t(L, 'upcoming')}</span>` : ''}
    <h1>${esc(p.title)}</h1>
    ${p.excerpt ? `<p class="lead">${esc(p.excerpt)}</p>` : ''}
    <div class="deal-clock">${dealStatus(rq, dl)}</div>
    ${dl.voucherCode ? `<div class="voucher"><span>${t(L, 'deal_code')}</span><code>${esc(dl.voucherCode)}</code><small>${t(L, 'deal_code_t')}</small></div>` : ''}
    ${!dl.active && !ended && dl.secondsToStart != null && p.startsAt ? `<div class="muted small">${t(L, 'deal_from', { d: esc(dateTime(rq, p.startsAt)) })}</div>` : ''}
    ${dl.active && p.endsAt ? `<div class="muted small">${t(L, 'deal_until', { d: esc(dateTime(rq, p.endsAt)) })}</div>` : ''}
  </div>
</section>
${ended ? dealGone(rq) : `${p.bodyHtml ? `<div class="prose cms-body">${cmsHtml(p.bodyHtml)}</div>` : ''}
${sectionsHtml(rq, p.sections, data)}
${pageProductsHtml(rq, p, { here, page, sort, heading: p.productsTitle || t(L, dl.active ? 'deal_products' : 'deal_products_soon') })}
${dl.terms ? `<details class="deal-terms"><summary>${t(L, 'deal_terms')}</summary><div>${paras(dl.terms)}</div></details>` : ''}`}`,
  });
}
function dealGone(rq) {
  const L = rq.lang;
  const running = rq.shell?.pages?.deals || [];
  return `<div class="empty"><h2>${t(L, 'deal_ended')}</h2><p>${t(L, 'deal_ended_t')}</p>
${running.length ? `<div class="blog-grid deal-grid">${running.slice(0, 3).map((x) => dealCard(rq, x)).join('')}</div>` : ''}
<p><a class="btn btn-primary" href="${BASE}/deals">${t(L, 'all_deals')}</a></p></div>`;
}
/** Alle lopende deals plus de deals die nog gaan beginnen. */
async function pageDeals(rq) {
  const L = rq.lang;
  const d = await gql(rq, 'deals + seo', Q.deals);
  const now = d.deals.filter((x) => x.deal?.active);
  const soon = d.deals.filter((x) => !x.deal?.active && x.deal?.secondsToStart != null);
  return layout(rq, {
    title: t(L, 'deals'), canonical: `${BASE}/deals`, seo: seoHead(d.seo, '/deals'),
    body: `<div class="crumbs"><a href="${BASE}/">${t(L, 'home')}</a> / ${t(L, 'deals')}</div><h1>${t(L, 'deals')}</h1>
${now.length ? `<div class="blog-grid deal-grid">${now.map((x) => dealCard(rq, x)).join('')}</div>` : `<div class="empty"><h3>${t(L, 'deals_none')}</h3><p>${t(L, 'deals_none_t')}</p></div>`}
${soon.length ? `<section class="block"><div class="block-head"><h2>${t(L, 'upcoming')}</h2></div><div class="blog-grid deal-grid">${soon.map((x) => dealCard(rq, x)).join('')}</div></section>` : ''}`,
  });
}
function pageBlog(rq) {
  const L = rq.lang;
  return layout(rq, { title: t(L, 'blog'), canonical: `${BASE}/blog`, body: `<div class="crumbs"><a href="${BASE}/">${t(L, 'home')}</a> / ${t(L, 'blog')}</div><h1>${t(L, 'blog')}</h1><div class="blog-grid">${rq.shell.pages.blog.map((p) => blogCard(rq, p)).join('')}</div>` });
}
function pageShipping(rq) {
  const L = rq.lang;
  const names = new Intl.DisplayNames([LOCALE[L]], { type: 'region' });
  const list = (rq.shell.countries.countries || []).map((c) => names.of(c) || c);
  return layout(rq, {
    title: t(L, 'shipping_returns'), canonical: `${BASE}/verzenden`,
    body: `<div class="crumbs"><a href="${BASE}/">${t(L, 'home')}</a> / ${t(L, 'shipping_returns')}</div><article class="prose"><h1>${t(L, 'shipping_returns')}</h1>
<p>${t(L, 'ship_page_t')}</p><p>${t(L, 'ship_to', { c: esc(list.join(', ')) })}</p><p>${t(L, 'return_line', { d: rq.shell.shop.returnDays })}.</p>
<p><a class="btn btn-ghost" href="${BASE}/bestelling">${t(L, 'guest_lookup')}</a></p></article>`,
  });
}

// ---------------------------------------------------------------- SEO

async function sitemap() {
  const s = await shopShell();
  const urls = [`${BASE}/`, `${BASE}/zoeken`, `${BASE}/sale`, `${BASE}/merken`, `${BASE}/blog`, `${BASE}/verzenden`];
  const walk = (cs) => cs.forEach((c) => { urls.push(catUrl(c.path)); walk(c.children || []); });
  walk(s.categories);
  s.facets.brands.forEach((b) => urls.push(`${BASE}/merk/${encodeURIComponent(b.value)}`));
  s.collections.forEach((c) => urls.push(`${BASE}/collectie/${encodeURIComponent(c.handle)}`));
  [...s.pages.footer, ...s.pages.menu, ...s.pages.deals, ...s.pages.brands].forEach((p) => urls.push(shopHref(p.url) || `${BASE}/pagina/${encodeURIComponent(p.slug)}`));
  if (s.pages.deals.length) urls.push(`${BASE}/deals`);
  s.pages.blog.forEach((p) => urls.push(`${BASE}/blog/${encodeURIComponent(p.slug)}`));
  const d = await gql(null, 'sitemap', `query { products(first: 60, inStock: true, sort: "popular") { nodes { ref title } } }`);
  d.products.nodes.forEach((p) => urls.push(productUrl(p)));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[...new Set(urls)].map((u) => `<url><loc>${esc(ORIGIN + u)}</loc></url>`).join('\n')}\n</urlset>\n`;
}

// ---------------------------------------------------------------- server

const STATIC = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };

function send(res, rq, status, body, headers = {}) {
  const h = {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin', 'x-frame-options': 'SAMEORIGIN', ...headers,
  };
  if (rq?.cookiesOut?.length) h['set-cookie'] = rq.cookiesOut;
  res.writeHead(status, h);
  res.end(body);
}
const redirect = (res, rq, to, status = 303) => send(res, rq, status, '', { location: to });

async function readForm(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) { size += c.length; if (size > 100_000) throw new ShopError(413, 'too_large'); chunks.push(c); }
  return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')));
}

function errorPage(rq, status, e) {
  const L = rq.lang;
  const msg = status === 404 ? t(L, 'notfound_t') : status === 429 ? t(L, 'rate') : t(L, 'unavailable_t');
  return layout(rq, { title: t(L, 'oops'), noindex: true, body: `<div class="empty"><h1>${status === 404 ? '404' : t(L, 'oops')}</h1><p>${esc(msg)}</p><a class="btn btn-primary" href="${BASE}/">${t(L, 'to_shop')}</a></div>` });
}

async function handle(req, res) {
  const u = new URL(req.url, 'http://x');
  let p = u.pathname;
  if (p === BASE) return redirect(res, null, `${BASE}/`, 301);
  if (!p.startsWith(`${BASE}/`)) return send(res, null, 404, 'Not found');
  p = p.slice(BASE.length) || '/';
  const cookies = parseCookies(req.headers.cookie);
  const lang = LANGS.includes(cookies[COOKIE.lang]) ? cookies[COOKIE.lang] : 'nl';
  const ip = String(req.headers['x-real-ip'] || req.socket.remoteAddress || '').slice(0, 64);
  const rq = { log: [], lang, ip, token: cookies[COOKIE.tok] || null, cartId: /^[0-9a-f-]{36}$/i.test(cookies[COOKIE.cart] || '') ? cookies[COOKIE.cart] : null, cookiesOut: [], path: `${BASE}${p}`, q: '' };
  if (cookies[COOKIE.flash]) { try { rq.flash = JSON.parse(cookies[COOKIE.flash]); } catch { /* */ } setCookie(rq, COOKIE.flash, '', 0); }
  try {
    if (p === '/healthz') return send(res, rq, 200, 'ok', { 'content-type': 'text/plain' });
    if (p.startsWith('/static/')) {
      const name = path.basename(p);
      const type = STATIC[path.extname(name)];
      const buf = type ? await readFile(path.join(HERE, 'public', name)).catch(() => null) : null;
      if (!buf) return send(res, null, 404, 'Not found');
      res.writeHead(200, { 'content-type': type, 'cache-control': 'public, max-age=3600' });
      return res.end(buf);
    }
    if (p === '/robots.txt') return send(res, null, 200, `User-agent: *\nDisallow: ${BASE}/account\nDisallow: ${BASE}/winkelwagen\nDisallow: ${BASE}/afrekenen\nSitemap: ${ORIGIN}${BASE}/sitemap.xml\n`, { 'content-type': 'text/plain' });
    if (p === '/sitemap.xml') return send(res, null, 200, await sitemap(), { 'content-type': 'application/xml', 'cache-control': 'public, max-age=3600' });
    if (p === '/api/suggest') {
      const q = (u.searchParams.get('q') || '').trim().slice(0, 60);
      const d = q.length >= 2 ? await gql(rq, 'suggest', Q.suggest, { q }) : { suggest: null };
      return send(res, rq, 200, JSON.stringify(d.suggest), { 'content-type': 'application/json' });
    }
    if (p.startsWith('/taal/')) {
      const l = p.slice(6);
      if (LANGS.includes(l)) setCookie(rq, COOKIE.lang, l, 365 * 86400);
      return redirect(res, rq, safeBack(u.searchParams.get('terug')) || `${BASE}/`);
    }

    if (req.method === 'POST') {
      // Alleen formulieren van deze winkel (cookies zijn SameSite=Lax; dit is de tweede slot).
      const origin = req.headers.origin;
      if (origin && origin !== ORIGIN && !origin.startsWith('http://127.0.0.1')) return send(res, rq, 403, 'Forbidden');
      const form = await readForm(req);
      rq.shell = await shopShell();
      if (p === '/winkelwagen/toevoegen') {
        const r = await addToCart(rq, form);
        if (r.err) flash(rq, r.err, 'err');
        const back = safeBack(r.back) || `${BASE}/winkelwagen`;
        return redirect(res, rq, r.ok && back.includes('/p/') ? `${back}${back.includes('?') ? '&' : '?'}toegevoegd=1` : r.ok ? `${BASE}/winkelwagen` : back);
      }
      if (p === '/winkelwagen/wijzig') { await changeLine(rq, form); return redirect(res, rq, `${BASE}/winkelwagen`); }
      if (p === '/winkelwagen/code' || p === '/winkelwagen/cadeaubon') {
        if (rq.cartId) {
          const input = p.endsWith('code') ? { voucherCode: String(form.code || '').trim() || null } : { giftCardCode: String(form.code || '').trim() };
          const r = (await gql(rq, 'cartUpdate', Q.cartUpdate, { id: rq.cartId, input })).cartUpdate;
          if (userErr(r)) flash(rq, userErr(r), 'err');
        }
        return redirect(res, rq, `${BASE}/winkelwagen`);
      }
      if (p === '/afrekenen') {
        const r = await submitCheckout(rq, form);
        if (r.redirect) return redirect(res, rq, r.redirect);
        const out = await pageCheckout(rq, { error: r.error, form: { ...form, terms: form.terms === '1' } });
        return send(res, rq, 422, out.html);
      }
      if (p === '/account/inloggen') {
        const r = (await gql(rq, 'customerLogin', Q.login, { email: form.email || '', password: form.password || '' }, { auth: false })).customerLogin;
        if (!r.token) return send(res, rq, 401, await pageLogin(rq, new URLSearchParams({ terug: form.terug || '' }), { error: userErr(r), form }));
        loginAs(rq, r.token);
        return redirect(res, rq, safeBack(form.terug) || `${BASE}/account`);
      }
      if (p === '/account/registreren') {
        const r = (await gql(rq, 'customerRegister', Q.register, { input: { email: form.email || '', password: form.password || '', firstName: form.firstName || null, lastName: form.lastName || null, marketingOptIn: form.optin === '1' } }, { auth: false })).customerRegister;
        if (!r.token) return send(res, rq, 422, await pageLogin(rq, new URLSearchParams({ terug: form.terug || '' }), { error: userErr(r), form }));
        loginAs(rq, r.token);
        return redirect(res, rq, safeBack(form.terug) || `${BASE}/account`);
      }
      if (p === '/account/uitloggen') { setCookie(rq, COOKIE.tok, '', 0); return redirect(res, rq, `${BASE}/`); }
      if (p === '/account') { await saveAccount(rq, form); return redirect(res, rq, `${BASE}/account`); }
      if (p === '/account/wachtwoord-vergeten') {
        const r = (await gql(rq, 'customerPasswordResetRequest', Q.resetRequest, { email: form.email || '', resetUrl: `${ORIGIN}${BASE}/account/wachtwoord` }, { auth: false })).customerPasswordResetRequest;
        flash(rq, userErr(r) || t(rq.lang, 'reset_sent'), userErr(r) ? 'err' : 'ok');
        return redirect(res, rq, `${BASE}/account/inloggen`);
      }
      if (p === '/account/wachtwoord') {
        const r = (await gql(rq, 'customerPasswordResetConfirm', Q.resetConfirm, { token: form.token || '', password: form.password || '' }, { auth: false })).customerPasswordResetConfirm;
        if (!r.token) { flash(rq, userErr(r), 'err'); return redirect(res, rq, `${BASE}/account/wachtwoord-vergeten`); }
        loginAs(rq, r.token);
        return redirect(res, rq, `${BASE}/account`);
      }
      const om = p.match(/^\/(account\/bestelling|bestelling)\/([0-9]{4,12})\/(retour|annuleren|opnieuw)$/);
      if (om) {
        const to = await orderAction(rq, om[2], om[3], form);
        if (to) return redirect(res, rq, to);
        if (om[1] === 'bestelling') { rq.header = await headerData(rq); return send(res, rq, 200, await pageGuestOrder(rq, { number: om[2], email: form.email })); }
        return redirect(res, rq, `${BASE}/account/bestelling/${om[2]}`);
      }
      if (p === '/bestelling') { rq.header = await headerData(rq); return send(res, rq, 200, await pageGuestOrder(rq, form)); }
      if (p === '/verlanglijst') return redirect(res, rq, await toggleWishlist(rq, form));
      if (p === '/review') {
        const r = (await gql(rq, 'reviewSubmit', Q.review, { ref: form.ref || '', input: { rating: Number(form.rating) || 5, title: form.title || null, body: form.body || null, name: form.name || null, email: form.email || null } })).reviewSubmit;
        flash(rq, userErr(r) || r.message, userErr(r) ? 'err' : 'ok');
        return redirect(res, rq, `${safeBack(form.terug) || `${BASE}/`}#reviews`);
      }
      if (p === '/nieuwsbrief') {
        const r = (await gql(rq, 'newsletterSubscribe', Q.newsletter, { email: form.email || '', consent: form.consent === '1' }, { auth: false })).newsletterSubscribe;
        flash(rq, userErr(r) || r.message || 'OK', userErr(r) ? 'err' : 'ok');
        return redirect(res, rq, `${BASE}/`);
      }
      return send(res, rq, 404, 'Not found');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, rq, 405, 'Method not allowed');

    rq.shell = await shopShell();
    rq.header = await headerData(rq);
    const params = u.searchParams;
    let out;
    const dec = (s) => decodeURIComponent(s);
    // Adressen zoals de Nimbi-winkel ze schrijft (in JSON-LD en in CMS-teksten): /?q=, /?merk=, /categorie/<slug>.
    if (p === '/' && params.get('q')) out = { redirect: url('/zoeken', { q: params.get('q') }) };
    else if (p === '/' && params.get('merk')) out = { redirect: `${BASE}/merk/${encodeURIComponent(params.get('merk'))}` };
    else if (p === '/') out = await pageHome(rq);
    else if (p.startsWith('/categorie/')) {
      const want = p.slice(11).replace(/\/$/, '');
      const find = (cs) => { for (const c of cs || []) { if (categorySlug(c.path) === want) return c; const x = find(c.children); if (x) return x; } return null; };
      const c = find(rq.shell.categories);
      if (!c) throw new ShopError(404, 'notfound');
      out = { redirect: catUrl(c.path) };
    }
    else if (p === '/zoeken') { rq.q = params.get('q') || ''; out = await pageList(rq, params, { mode: 'search' }); }
    else if (p === '/sale') out = await pageList(rq, params, { mode: 'sale' });
    else if (p.startsWith('/c/')) out = await pageList(rq, params, { mode: 'category', value: p.slice(3).split('/').map(dec).join(' > ') });
    else if (p.startsWith('/merk/')) out = await pageList(rq, params, { mode: 'brand', value: dec(p.slice(6)) });
    else if (p.startsWith('/collectie/')) out = await pageCollection(rq, params, dec(p.slice(11)));
    else if (p.startsWith('/p/')) {
      const rest = p.slice(3);
      const i = rest.indexOf('--');
      // /p/<titel>--<ref> (deze demo) of /p/<ref> (zoals de Nimbi-winkel en seo() het schrijven); canonical is altijd de eerste vorm.
      out = await pageProduct(rq, params, dec(i < 0 ? rest : rest.slice(i + 2)));
    } else if (p === '/merken') out = await pageBrands(rq);
    else if (p === '/winkelwagen') out = await pageCart(rq);
    else if (p === '/afrekenen') out = await pageCheckout(rq);
    else if (p === '/bedankt') out = await pageThanks(rq, params);
    else if (p === '/account/inloggen') out = await pageLogin(rq, params);
    else if (p === '/account') out = await pageAccount(rq);
    else if (p.startsWith('/account/bestelling/')) out = await pageOrder(rq, dec(p.slice(20)));
    else if (p === '/account/wachtwoord-vergeten') {
      out = layout(rq, { title: t(rq.lang, 'forgot'), noindex: true, body: `<div class="auth one"><section><h1>${t(rq.lang, 'forgot')}</h1><form method="post" action="${BASE}/account/wachtwoord-vergeten"><label>${t(rq.lang, 'email')}<input type="email" name="email" required></label><button class="btn btn-primary btn-block">${t(rq.lang, 'send')}</button></form></section></div>` });
    } else if (p === '/account/wachtwoord') {
      out = layout(rq, { title: t(rq.lang, 'reset_title'), noindex: true, body: `<div class="auth one"><section><h1>${t(rq.lang, 'reset_title')}</h1><form method="post" action="${BASE}/account/wachtwoord"><input type="hidden" name="token" value="${esc(params.get('token') || '')}"><label>${t(rq.lang, 'password')} <span class="muted">(${t(rq.lang, 'password_hint')})</span><input type="password" name="password" required minlength="10" autocomplete="new-password"></label><button class="btn btn-primary btn-block">${t(rq.lang, 'reset_set')}</button></form></section></div>` });
    } else if (p === '/bestelling') out = await pageGuestOrder(rq);
    else if (p === '/verlanglijst') out = await pageWishlist(rq);
    else if (p === '/blog') out = pageBlog(rq);
    else if (p.startsWith('/blog/')) out = await pageCms(rq, params, dec(p.slice(6)), { blog: true });
    else if (p.startsWith('/pagina/')) out = await pageCms(rq, params, dec(p.slice(8)));
    else if (p === '/deals') out = await pageDeals(rq);
    else if (p.startsWith('/deal/')) out = await pageDeal(rq, params, dec(p.slice(6)));
    else if (p === '/verzenden') out = pageShipping(rq);
    else throw new ShopError(404, 'notfound');
    if (out?.redirect) return redirect(res, rq, out.redirect, 302);
    return send(res, rq, out?.status || 200, typeof out === 'string' ? out : out.html);
  } catch (e) {
    const status = e instanceof ShopError ? e.status : 500;
    if (status >= 500) console.error('[demowinkel]', req.method, req.url, e.stack || e.message);
    try { rq.shell = rq.shell || shell.data; } catch { /* */ }
    return send(res, rq, status, errorPage(rq, status, e));
  }
}

async function headerData(rq) {
  if (!rq.cartId && !rq.token) return {};
  const d = await gql(rq, 'header (winkelwagen + klant)', Q.header, { cart: rq.cartId || '00000000-0000-0000-0000-000000000000', withCart: !!rq.cartId, withCustomer: !!rq.token }).catch(() => ({}));
  if (rq.token && d && d.customer === null) { setCookie(rq, COOKIE.tok, '', 0); rq.token = null; }
  if (rq.cartId && d && d.cart === null) { setCookie(rq, COOKIE.cart, '', 0); rq.cartId = null; }
  return d || {};
}

const server = http.createServer((req, res) => { handle(req, res).catch((e) => { console.error('[demowinkel]', e); try { res.writeHead(500); res.end('error'); } catch { /* */ } }); });
server.listen(PORT, HOST, () => {
  console.log(`[demowinkel] http://${HOST}:${PORT}${BASE}/ → ${GQL_URL}`);
  shopShell().catch((e) => console.error('[demowinkel] eerste laadronde mislukt:', e.message));
});
