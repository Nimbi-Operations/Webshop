// Demowinkel: kleine verbeteringen bovenop de server-HTML (alles werkt ook zonder JavaScript).
(() => {
  const BASE = document.body.dataset.base || '';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const lang = document.documentElement.lang || 'nl';
  const loc = { nl: 'nl-NL', en: 'en-GB', es: 'es-ES' }[lang] || 'nl-NL';
  const eur = (n) => new Intl.NumberFormat(loc, { style: 'currency', currency: 'EUR' }).format(n || 0);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TXT = {
    nl: { sold_out: 'Uitverkocht', last: (n) => `Nog ${n} op voorraad`, in: 'Op voorraad', products: 'Producten', brands: 'Merken', cats: 'Categorieën', all: (n) => `Alle ${n} resultaten` },
    en: { sold_out: 'Sold out', last: (n) => `Only ${n} left`, in: 'In stock', products: 'Products', brands: 'Brands', cats: 'Categories', all: (n) => `All ${n} results` },
    es: { sold_out: 'Agotado', last: (n) => `Quedan ${n}`, in: 'En stock', products: 'Productos', brands: 'Marcas', cats: 'Categorías', all: (n) => `Los ${n} resultados` },
  }[lang] || {};

  // GraphQL-paneel
  const panel = $('[data-gql-panel]');
  $$('[data-gql-open]').forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); if (panel) panel.hidden = false; }));
  $('[data-gql-close]')?.addEventListener('click', () => { panel.hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (panel) panel.hidden = true; closeSuggest(); } });

  // Mobiel menu en filters
  $('[data-nav-toggle]')?.addEventListener('click', () => $('[data-nav]')?.classList.toggle('open'));
  $('[data-filters-toggle]')?.addEventListener('click', () => $('[data-filters]')?.classList.toggle('open'));

  // Filters, sortering en voorraad direct toepassen
  $$('[data-autosubmit]').forEach((el) => el.addEventListener('change', () => {
    const f = el.form; if (!f) return;
    $$('input[name="pagina"]', f).forEach((x) => x.remove());
    f.requestSubmit ? f.requestSubmit() : f.submit();
  }));
  const stock = $('[data-stock-toggle]');
  stock?.addEventListener('change', () => { $('[data-stock-field]').value = stock.checked ? '' : '0'; stock.form.submit(); });
  // Lege velden niet in de URL
  $('[data-filter-form]')?.addEventListener('submit', (e) => { $$('input, select', e.target).forEach((x) => { if (!x.value) x.disabled = true; }); });

  // Bevestigen (annuleren)
  $$('form[data-confirm]').forEach((f) => f.addEventListener('submit', (e) => { if (!window.confirm(f.dataset.confirm)) e.preventDefault(); }));

  // Productpagina: foto's, maat, aantal
  const pdata = $('#product-data');
  if (pdata) {
    const product = JSON.parse(pdata.textContent);
    const priceEl = $('[data-price]');
    const stockEl = $('[data-stock]');
    const skuEl = $('[data-sku]');
    const addBtn = $('.btn-add');
    const render = (v) => {
      if (!v) return;
      const sale = v.was && v.was > v.price;
      priceEl.innerHTML = `${sale ? `<s>${eur(v.was)}</s> ` : ''}<strong>${eur(v.price)}</strong>${sale ? ` <span class="badge-inline">-${Math.round((1 - v.price / v.was) * 100)}%</span>` : ''}`;
      if (stockEl) stockEl.textContent = !v.inStock ? TXT.sold_out : v.stock != null && v.stock <= 3 ? TXT.last(v.stock) : TXT.in;
      skuEl.value = v.id;
      if (addBtn) addBtn.disabled = !v.inStock;
    };
    $$('[data-variant]').forEach((b) => b.addEventListener('click', () => {
      $$('[data-variant]').forEach((x) => x.classList.toggle('on', x === b));
      render(product.variants.find((v) => v.id === b.dataset.variant));
    }));
    const qty = $('[data-qty-input]');
    $$('[data-qty]').forEach((b) => b.addEventListener('click', () => { qty.value = Math.max(1, Math.min(20, (Number(qty.value) || 1) + Number(b.dataset.qty))); }));
    $$('[data-thumb]').forEach((b) => b.addEventListener('click', () => {
      $('[data-main]').src = b.dataset.thumb;
      $$('[data-thumb]').forEach((x) => x.classList.toggle('on', x === b));
    }));
    render(product.variants.find((v) => v.id === skuEl.value));
  }

  // Zoeksuggesties terwijl je typt (via de server: query suggest)
  const form = $('[data-suggest]');
  const box = $('[data-suggest-box]');
  let timer = null; let last = '';
  function closeSuggest() { if (box) { box.hidden = true; box.innerHTML = ''; } }
  if (form && box) {
    const input = $('input[name="q"]', form);
    input.addEventListener('input', () => {
      clearTimeout(timer);
      const q = input.value.trim();
      if (q.length < 2) { closeSuggest(); return; }
      timer = setTimeout(async () => {
        if (q === last) return;
        last = q;
        try {
          const r = await fetch(`${BASE}/api/suggest?q=${encodeURIComponent(q)}`, { headers: { accept: 'application/json' } });
          const s = await r.json();
          if (!s || input.value.trim() !== q) return;
          const parts = [];
          if (s.products?.length) parts.push(`<div class="sg-h">${TXT.products}</div>${s.products.slice(0, 5).map((p) => `<a class="sg-p" href="${BASE}/p/x--${encodeURIComponent(p.ref)}?zoek=${encodeURIComponent(q)}">${p.image ? `<img src="${esc(p.image)}" alt="">` : '<span></span>'}<span><small>${esc(p.brand || '')}</small>${esc(p.title)}</span><b>${eur(p.price)}</b></a>`).join('')}`);
          if (s.brands?.length) parts.push(`<div class="sg-h">${TXT.brands}</div><div class="sg-chips">${s.brands.slice(0, 6).map((b) => `<a href="${BASE}/merk/${encodeURIComponent(b)}">${esc(b)}</a>`).join('')}</div>`);
          if (s.categories?.length) parts.push(`<div class="sg-h">${TXT.cats}</div>${s.categories.slice(0, 4).map((c) => `<a class="sg-c" href="${BASE}/c/${c.split('>').map((x) => encodeURIComponent(x.trim())).join('/')}">${esc(c.split('>').map((x) => x.trim()).join(' › '))}</a>`).join('')}`);
          if (!parts.length) { closeSuggest(); return; }
          parts.push(`<a class="sg-all" href="${BASE}/zoeken?q=${encodeURIComponent(q)}">${TXT.all(s.totalCount || '')} →</a>`);
          box.innerHTML = parts.join('');
          box.hidden = false;
        } catch { closeSuggest(); }
      }, 180);
    });
    document.addEventListener('click', (e) => { if (!form.contains(e.target)) closeSuggest(); });
  }
})();
