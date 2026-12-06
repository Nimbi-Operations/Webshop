# Server-rendered example shop (GraphQL only)

A complete example shop rendered on the server, built only on the Storefront GraphQL API
(`POST /api/store/<slug>/graphql`). Node 20+, no dependencies; every page also works without JavaScript.

```bash
node server.mjs                     # http://127.0.0.1:3095/
```

| Variable | Default | |
| --- | --- | --- |
| `NIMBI_API_BASE` | `https://dev.nimbi.world` | API host the server calls |
| `SHOP_SLUG` | `nimbi-mode` | shop slug |
| `PUBLIC_ORIGIN` | `http://127.0.0.1:<PORT>` | public address of this server (canonical, sitemap, return URL after payment, form origin check) |
| `PUBLIC_API_ORIGIN` | `NIMBI_API_BASE` | where the browser loads uploaded files (`/api/files/...`) |
| `BASE_PATH` | *(empty)* | path the shop is served under, e.g. `/demo` |
| `PORT` / `HOST` | `3095` / `127.0.0.1` | |
| `SHOP_NAME` | `Nimbi Demowinkel` | |

- `server.mjs`: routing, GraphQL queries (object `Q`) and HTML. Each page is one GraphQL call where possible.
- Cookies (httpOnly, Secure, SameSite=Lax): `ndw_cart` = cart id, `ndw_tok` = customer token, `ndw_lang` = language.
- The visitor's IP goes along in `X-Forwarded-For` so that rate limits apply per visitor.
- `public/shop.js`: size picker, photos, search suggestions, filters and a panel (bottom right) that shows the
  GraphQL queries used to build the page.
- `i18n.mjs`: texts in Dutch, English and Spanish.

Same licence as the rest of this repository: see `../../LICENSE`.
