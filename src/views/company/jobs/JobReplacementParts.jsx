import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { db } from "../../../utils/config";
import { getProductDisplayName } from "../../../utils/productCatalog";
import { linkJobReplacementPart, loadJobReplacementParts } from "../../../utils/jobReplacementParts";

const buttonClass = "rounded-md border border-blue-200 px-3 py-1.5 text-sm font-semibold text-blue-700 disabled:opacity-50";

function PartRow({ part, canLink, canOpenCatalog, saving, onLink }) {
  const [selection, setSelection] = useState("");
  const { linkedProduct, matches } = part;
  const candidate = matches.length === 1 ? matches[0] : matches.find((product) => product.id === selection);
  const status = linkedProduct ? "Linked" : matches.length ? "Available to link" : "Needs a product";
  const tone = linkedProduct ? "bg-emerald-50 text-emerald-800" :
    matches.length ? "bg-blue-50 text-blue-800" : "bg-amber-50 text-amber-900";

  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2.5">
      <div className="min-w-0">
        <p className="break-words text-sm font-semibold text-slate-900">{part.name}</p>
        {part.sku && <p className="text-xs text-slate-600">SKU {part.sku}</p>}
        {linkedProduct && <p className="text-xs text-slate-600">{getProductDisplayName(linkedProduct)}</p>}
        {!linkedProduct && matches.length === 1 &&
          <p className="text-xs text-slate-600">{getProductDisplayName(candidate)}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-md px-2 py-1 text-xs font-semibold ${tone}`}>{status}</span>
        {!matches.length && !linkedProduct && canOpenCatalog &&
          <Link to="/company/product-catalog" className={buttonClass}>Product Catalog</Link>}
        {canLink && !!matches.length && (
          <>
            {matches.length > 1 && (
              <select aria-label={`Product for ${part.name}`} value={selection} disabled={saving}
                onChange={(event) => setSelection(event.target.value)}
                className="max-w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              >
                <option value="">Choose product</option>
                {matches.map((product) => (
                  <option key={product.id} value={product.id}>
                    {getProductDisplayName(product)}{product.sku ? ` · ${product.sku}` : ""}
                  </option>
                ))}
              </select>
            )}
            <button type="button" className={buttonClass} aria-label={`Link product for ${part.name}`}
              disabled={!candidate || saving} onClick={() => onLink(candidate.id)}>
              {saving ? "Saving…" : "Link product"}
            </button>
          </>
        )}
      </div>
    </li>
  );
}

export default function JobReplacementParts({ companyId, equipmentKey, canLink, canOpenCatalog }) {
  const [groups, setGroups] = useState(null);
  const [loadError, setLoadError] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    loadJobReplacementParts(db, companyId, JSON.parse(equipmentKey)).then((results) => {
      if (active) {
        setGroups(results);
        setLoadError(false);
      }
    }).catch(() => {
      if (active) setLoadError(true);
    });
    return () => { active = false; };
  }, [companyId, equipmentKey, revision]);

  async function link(group, part, productId) {
    setSaving(`${group.id}/${part.id}`);
    setSaveError("");
    try {
      await linkJobReplacementPart(db, {
        companyId, equipmentId: group.id, modelId: group.catalogModelId, partId: part.id, productId,
      });
      setGroups(null);
      setRevision((previous) => previous + 1);
    } catch (error) {
      setSaveError(error.code ? "Could not link the product. Refresh the parts and try again." : error.message);
    } finally {
      setSaving("");
    }
  }

  if (groups?.length === 0 && !loadError) return null;

  return (
    <section aria-label="Common replacement parts" className="rounded-md border border-slate-200 bg-white px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h5 className="text-sm font-bold text-slate-950">Common replacement parts</h5>
        {(groups || loadError) && (
          <button type="button" className={buttonClass} disabled={Boolean(saving)} onClick={() => {
            setGroups(null);
            setLoadError(false);
            setSaveError("");
            setRevision((previous) => previous + 1);
          }}>Refresh parts</button>
        )}
      </div>
      {loadError && <p role="alert" className="mt-2 text-sm text-rose-700">Replacement parts could not be loaded.</p>}
      {saveError && <p role="alert" className="mt-2 text-sm text-rose-700">{saveError}</p>}
      {!groups && !loadError && <p role="status" className="mt-2 text-sm text-slate-600">Loading replacement parts…</p>}
      {groups?.map((group) => (
        <div key={group.id} className="mt-3 border-t border-slate-200 pt-2">
          <h6 className="text-sm font-semibold text-slate-700">{group.name}</h6>
          {group.parts.length ? (
            <ul className="divide-y divide-slate-100">
              {group.parts.map((part) => (
                <PartRow key={part.id} part={part} canLink={canLink} canOpenCatalog={canOpenCatalog}
                  saving={Boolean(saving)} onLink={(productId) => link(group, part, productId)} />
              ))}
            </ul>
          ) : <p className="mt-1 text-sm text-slate-600">No replacement parts are listed for this model.</p>}
        </div>
      ))}
    </section>
  );
}
