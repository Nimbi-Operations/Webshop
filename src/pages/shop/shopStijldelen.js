// Deel van ShopPage.jsx (de winkel, /shop/:slug): onderdelen die pas laden als ze nodig zijn (afrekenen, bedankt en retourportaal).
import { luiePagina } from './front/luiePagina'; // pagina's die pas laden als iemand ze opent

const CheckoutPlus = luiePagina(() => import('./checkout/CheckoutPlus'));
const ThankYouPlus = luiePagina(() => import('./checkout/ThankYouPlus'));
const ReturnPortal = luiePagina(() => import('./returns/ReturnPortal'));

export { CheckoutPlus, ThankYouPlus, ReturnPortal };
