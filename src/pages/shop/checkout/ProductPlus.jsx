// Productpagina-extra's (F10): video (YouTube/Vimeo pas na een klik, zonder cookies vooraf; of een
// eigen MP4), maattabel, kleurstalen uit de instellingen van de winkel, personalisatievelden met
// meerprijs, pre-order/nabestelling. Gegevens: GET /checkout-plus/products/:ref.

import React, { useEffect, useState } from 'react';
import { tNL, tNLt } from '../../../i18n/tNL';
import { SUB, LINE, BG, ghost, input, label, linkBtn, eurText } from './ui';

export function useProductExtras(api, ref) {
  const [x, setX] = useState(null);
  useEffect(() => { setX(null); if (ref) api(`/checkout-plus/products/${encodeURIComponent(ref)}`).then(setX).catch(() => setX({})); }, [api, ref]);
  return x;
}

/** Kleur van een kleurnaam: eerst de tabel van de winkel, dan de ingebouwde (fallback). */
export function swatchColor(name, swatches, fallback = () => null) {
  const n = String(name || '').trim().toLowerCase();
  if (!n) return null;
  if (swatches?.[n]) return swatches[n];
  const word = n.split(/[\s/-]+/).find((w) => swatches?.[w]);
  return word ? swatches[word] : fallback(name);
}

export function ProductVideo({ video }) {
  const [play, setPlay] = useState(false);
  if (!video) return null;
  if (video.kind === 'mp4') {
    return <video controls preload="none" playsInline style={{ width: '100%', marginTop: 12, background: '#000' }} aria-label={video.title || tNL("Productvideo")}><source src={video.url} type="video/mp4" /></video>;
  }
  if (play) {
    return (
      <div style={{ position: 'relative', paddingTop: '56.25%', marginTop: 12, background: '#000' }}>
        <iframe src={video.embed_url} title={video.title || tNL("Productvideo")} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 0 }} />
      </div>
    );
  }
  return (
    <div style={{ marginTop: 12, border: `1px solid ${LINE}`, background: BG, padding: 16, textAlign: 'center' }}>
      <button type="button" onClick={() => setPlay(true)} style={{ ...ghost, fontSize: 15, fontWeight: 600 }} aria-label={tNL("Video afspelen")}>▶ {video.title || tNL("Bekijk de video")}</button>
      <p style={{ fontSize: 12, color: SUB, margin: '8px 0 0' }}>{tNLt`De video komt van ${video.provider}. Pas als je op afspelen klikt, maken we verbinding en kan ${video.provider} gegevens verwerken.`}</p>
    </div>
  );
}

export function SizeChart({ chart }) {
  const [open, setOpen] = useState(false);
  if (!chart) return null;
  const cell = { padding: '6px 10px', borderBottom: `1px solid ${LINE}`, textAlign: 'left', fontSize: 14 };
  return (
    <>
      <button type="button" style={{ ...linkBtn, fontSize: 13, marginLeft: 8 }} onClick={() => setOpen(true)}>{tNL("Maattabel")}</button>
      {open && (
        <div role="dialog" aria-modal="true" aria-label={chart.name} onClick={() => setOpen(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: '#fff', maxWidth: 640, width: '100%', maxHeight: '85vh', overflow: 'auto', padding: 20, position: 'relative' }}>
            <button type="button" aria-label={tNL("Sluiten")} onClick={() => setOpen(false)} style={{ position: 'absolute', right: 10, top: 6, background: 'none', border: 0, fontSize: 22, cursor: 'pointer' }}>×</button>
            <h2 style={{ marginTop: 0, fontSize: 19 }}>{chart.name}</h2>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                <thead><tr>{chart.columns.map((c) => <th key={c} style={{ ...cell, fontWeight: 700, background: BG }}>{c}</th>)}</tr></thead>
                <tbody>{chart.rows.map((r, i) => <tr key={i}>{r.map((v, k) => <td key={k} style={cell}>{v}</td>)}</tr>)}</tbody>
              </table>
            </div>
            {chart.note && <p style={{ fontSize: 13, color: SUB }}>{chart.note}</p>}
          </div>
        </div>
      )}
    </>
  );
}

/** Personalisatievelden. values: { key: tekst }. */
export function Personalisation({ fields, values, onChange, missing = [] }) {
  if (!fields?.length) return null;
  return (
    <fieldset style={{ border: `1px solid ${LINE}`, padding: '10px 12px', margin: '0 0 14px' }}>
      <legend style={{ fontSize: 13, fontWeight: 600 }}>{tNL("Personaliseren")}</legend>
      {fields.map((f) => (
        <label key={f.key} style={{ display: 'block', marginBottom: 10 }}>
          <span style={label}>{f.label}{f.required ? ' *' : ''}{f.surcharge_eur > 0 ? <span style={{ color: SUB, fontWeight: 400 }}> · + {eurText(f.surcharge_eur)}</span> : null}</span>
          <input style={{ ...input, borderColor: missing.includes(f.key) ? '#dc2626' : LINE }} maxLength={f.max_length} value={values[f.key] || ''}
            onChange={(e) => onChange({ ...values, [f.key]: e.target.value })} aria-invalid={missing.includes(f.key) || undefined} />
          <span style={{ fontSize: 12, color: SUB }}>{tNLt`${(values[f.key] || '').length} van ${f.max_length} tekens`}</span>
        </label>
      ))}
    </fieldset>
  );
}
/** Puur: welke verplichte velden leeg zijn; en de eigenschappen zoals ze naar de winkelwagen gaan. */
export function personalisationState(fields, values) {
  const missing = (fields || []).filter((f) => f.required && !String(values[f.key] || '').trim()).map((f) => f.key);
  const props = Object.fromEntries((fields || []).map((f) => [f.key, String(values[f.key] || '').trim().slice(0, f.max_length)]).filter(([, v]) => v));
  return { missing, properties: Object.keys(props).length ? props : null };
}

export function PreorderNotice({ preorder, variant }) {
  if (!preorder) return null;
  const short = variant && variant.in_stock === false;
  if (preorder.mode === 'backorder' && !short) return null;
  return <div role="note" style={{ background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', padding: '8px 12px', fontSize: 14, marginBottom: 12 }}>{preorder.text}{preorder.note ? ` · ${preorder.note}` : ''}</div>;
}
