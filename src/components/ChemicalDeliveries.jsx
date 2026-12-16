import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { collection, getDocs, limit, query, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { Link } from "react-router-dom";
import { v4 as uuidv4 } from "uuid";
import { db, functions } from "../utils/config";
import { getProductDisplayName, productCatalogCollectionRef } from "../utils/productCatalog";
import { userFacingErrorMessage } from "../utils/permissionErrors";
import { Context } from "../context/AuthContext";

const inputClass = "block w-full rounded border border-slate-300 bg-white px-2 py-1.5";
const buttonClass = "rounded border border-slate-300 bg-white px-3 py-1.5 font-semibold disabled:opacity-50";
const money = cents => cents == null ? "Unavailable" : new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" }).format(cents / 100);
const statusLabel = {
  dispatched: "Dispatched", partial: "Partially received", received: "Received",
  awaitingReceipt: "Awaiting receipt", costChanged: "Vendor cost review", verified: "Cost verified", approved: "Cost reviewed",
};

function useDeliveries(companyId, scope, readAction = "list") {
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(null);
  const invoke = useCallback(async (action, payload) => (await httpsCallable(functions, "manageChemicalDeliveries")({
    companyId, action, ...scope, ...payload,
  })).data, [companyId, scope]);
  const refresh = useCallback(async () => {
    try { setResult(await invoke(readAction)); }
    catch (cause) { setError(userFacingErrorMessage(cause, "Could not load deliveries.")); }
  }, [invoke, readAction]);
  useEffect(() => { refresh(); }, [refresh]);

  async function save(action, data) {
    setBusy(true);
    setError("");
    try {
      const signature = JSON.stringify([action, data]);
      const requestId = pending.current?.signature === signature ? pending.current.id : uuidv4();
      pending.current = { signature, id: requestId };
      await invoke(action, { ...data, requestId });
      pending.current = null;
      await refresh();
      return true;
    } catch (cause) {
      setError(userFacingErrorMessage(cause, "Could not save the delivery."));
      if (cause.code === "functions/aborted") await refresh();
      return false;
    } finally {
      setBusy(false);
    }
  }

  return { result, busy, error, save, refresh };
}

function useCompanyList(companyId, path, enabled = true) {
  const [values, setValues] = useState([]);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    getDocs(collection(db, "companies", companyId, ...path.split("/"))).then(snapshot => {
      if (active) setValues(snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id })));
    }).catch(cause => {
      if (active) setError(userFacingErrorMessage(cause, "Could not load choices."));
    });
    return () => { active = false; };
  }, [companyId, enabled, path]);
  return { values, error };
}

function Field({ label, children }) {
  return <label className="block">{label}{children}</label>;
}

function DispatchForm({ companyId, requests, busy, onSave }) {
  const [selected, setSelected] = useState([]);
  const [method, setMethod] = useState("vendor");
  const [techId, setTechId] = useState("");
  const vendors = useCompanyList(companyId, "associatedBusinesses", method === "vendor");
  const crew = useCompanyList(companyId, "companyUsers", method === "crew");
  const [stops, setStops] = useState([]);
  const [stopError, setStopError] = useState("");
  const first = requests.find(row => row.id === selected[0]);
  const siteId = first?.serviceLocationId;
  const tech = crew.values.find(row => row.id === techId);
  const techUid = tech?.userId;
  useEffect(() => {
    setStops([]);
    setStopError("");
    if (method !== "crew" || !siteId || !techUid) return undefined;
    let current = true;
    getDocs(query(collection(db, "companies", companyId, "serviceStops"), where("serviceLocationId", "==", siteId), limit(150)))
      .then(snapshot => {
        if (current) setStops(snapshot.docs.map(doc => ({...doc.data(), id: doc.id}))
          .filter(row => [techId, techUid].includes(row.techId) && !["finished", "skipped", "canceled", "cancelled"].includes(String(row.operationStatus || "").toLowerCase()))
          .sort((a, b) => (b.serviceDate?.seconds || 0) - (a.serviceDate?.seconds || 0)));
      })
      .catch(cause => { if (current) setStopError(userFacingErrorMessage(cause, "Could not load route stops.")); });
    return () => { current = false; };
  }, [companyId, method, siteId, techId, techUid]);
  if (!requests.length) return <p className="text-slate-600">No open delivery requests.</p>;
  return (
    <form className="space-y-3 rounded border p-4" onSubmit={async event => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(event.currentTarget));
      if (await onSave("dispatch", { ...values, requestIds: selected, method })) setSelected([]);
    }}>
      <h3 className="font-semibold">Dispatch open requests</h3>
      {requests.map(row => (
        <label key={row.id} className="flex items-center gap-2">
          <input type="checkbox" checked={selected.includes(row.id)} disabled={Boolean(first && first.serviceLocationId !== row.serviceLocationId)}
            onChange={event => setSelected(event.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))} />
          <span>{row.siteName} · {row.quantity} × {row.stock?.capacity} gal {row.stock?.productName}
            {row.stock && ` · ${row.stock.full} full spares`}{row.note && ` · ${row.note}`}</span>
        </label>
      ))}
      {selected.length > 0 && <>
        <Field label="Fulfillment">
          <select className={inputClass} value={method} onChange={event => setMethod(event.target.value)}>
            <option value="vendor">Outside vendor</option><option value="crew">Company crew</option>
          </select>
        </Field>
        {method === "vendor" ? <>
          <Field label="Vendor">
            <select name="vendorId" className={inputClass} required defaultValue="">
              <option value="">Choose vendor</option>
              {vendors.values.map(row => <option key={row.id} value={row.id}>{row.name || row.businessName || row.companyName || row.id}</option>)}
            </select>
          </Field>
          <Field label="Order reference"><input name="vendorOrderReference" className={inputClass} maxLength={100} /></Field>
          {vendors.error && <p role="alert">{vendors.error}</p>}
        </> : <>
          <Field label="Crew member">
            <select name="techId" className={inputClass} value={techId} onChange={event => setTechId(event.target.value)} required>
              <option value="">Choose crew member</option>
              {crew.values.filter(row => row.userId && row.active !== false).map(row =>
                <option key={row.id} value={row.id}>{row.userName || [row.firstName, row.lastName].filter(Boolean).join(" ")}</option>)}
            </select>
          </Field>
          <Field label="Route stop">
            <select key={techId} name="stopId" className={inputClass} defaultValue="">
              <option value="">Standalone delivery</option>
              {stops.map(row => <option key={row.id} value={row.id}>{row.serviceDate?.toDate?.().toLocaleDateString()} · {row.type || "Service stop"}</option>)}
            </select>
          </Field>
          {(crew.error || stopError) && <p role="alert">{crew.error || stopError}</p>}
        </>}
        <Field label="Expected date"><input type="date" name="expectedDate" className={inputClass} required /></Field>
        <button className={buttonClass} disabled={busy}>Dispatch delivery</button>
      </>}
    </form>
  );
}

function ReceiveForm({ order, busy, onSave }) {
  const localDate = new Date().toLocaleDateString("en-CA");
  return <form className="space-y-2" onSubmit={async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const lines = order.lines.map(line => ({
      stockId: line.stockId, quantity: Number(form.get(`qty-${line.stockId}`)), empties: Number(form.get(`empty-${line.stockId}`)),
    }));
    await onSave("receive", { orderId: order.id, revision: order.revision, lines,
      deliveredDate: form.get("deliveredDate"), dropReference: form.get("dropReference") });
  }}>
    <Field label="Actual delivery date"><input className={inputClass} name="deliveredDate" type="date" defaultValue={localDate} required /></Field>
    <Field label={order.method === "vendor" ? "Vendor delivery ticket or receipt number" : "Drop reference"}>
      <input className={inputClass} name="dropReference" maxLength={100} required />
    </Field>
    {order.lines.map(line => (
      <fieldset key={line.stockId} className="grid grid-cols-2 gap-2">
        <legend className="font-semibold">{line.name} · {line.capacity} gal</legend>
        <Field label="Drums received"><input className={inputClass} name={`qty-${line.stockId}`} type="number" min={0} max={line.requested - line.received} defaultValue={0} required /></Field>
        <Field label="Empties collected"><input className={inputClass} name={`empty-${line.stockId}`} type="number" min={0} defaultValue={0} required /></Field>
      </fieldset>
    ))}
    <button className={buttonClass} disabled={busy}>Record receipt of drums</button>
  </form>;
}

function MatchReceipt({ companyId, order, drop, busy, onSave }) {
  const [candidates, setCandidates] = useState([]);
  const [loadError, setLoadError] = useState("");
  useEffect(() => {
    let active = true;
    const purchases = collection(db, "companies", companyId, "purchasedItems");
    Promise.all(["venderId", "vendorId"].map(field => getDocs(query(purchases, where(field, "==", order.vendorId), limit(200)))))
      .then(groups => {
        const values = new Map(groups.flatMap(snapshot => snapshot.docs.map(doc => [doc.id, { ...doc.data(), id: doc.id }])));
        if (active) setCandidates([...values.values()].filter(row => row.receiptId && !row.returned && !row.chemicalDeliveryDropId));
      })
      .catch(cause => { if (active) setLoadError(userFacingErrorMessage(cause, "Could not load purchases.")); });
    return () => { active = false; };
  }, [companyId, order.vendorId]);

  return <div className="space-y-2">
    {loadError && <p role="alert">{loadError}</p>}
    {(drop.lines || order.lines).filter(line => !line.match).map(line => (
      <form key={line.stockId} className="flex flex-wrap items-end gap-2" onSubmit={async event => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        await onSave("matchReceipt", { orderId: order.id, dropId: drop.id, stockId: line.stockId, purchasedItemId: values.get("purchase") });
      }}>
        <Field label={`Purchased item for ${line.name}`}>
          <select className={inputClass} name="purchase" defaultValue="" required>
            <option value="">Choose receipt line</option>
            {candidates.map(row => <option key={row.id} value={row.id}>
              {row.name || row.itemName || "Purchase"} · {row.quantityString ?? row.quantity} × {money(row.price)} · {row.invoiceNum || row.receiptId}
            </option>)}
          </select>
        </Field>
        <button className={buttonClass} disabled={busy}>Match receipt line</button>
      </form>
    ))}
  </div>;
}

function DeliveryCard({ companyId, order, permissions, busy, save }) {
  const [receive, setReceive] = useState(false);
  const [matching, setMatching] = useState("");
  return <article className="space-y-3 rounded border p-4">
    <h3 className="font-semibold">{order.siteName} · {order.vendorName || order.assignedName || "Company crew"}</h3>
    <p>{statusLabel[order.status]} · Expected {order.expectedDate}{order.vendorOrderReference && ` · Order ${order.vendorOrderReference}`}</p>
    <ul>
      {order.lines.map(line => <li key={line.stockId}>
        {line.name} · {line.capacity} gal · {line.received} of {line.requested} received · {line.emptyPickedUp} empties collected
      </li>)}
    </ul>
    {order.status !== "received" && <button type="button" className={buttonClass} onClick={() => setReceive(!receive)}>{receive ? "Hide receiving" : "Confirm delivery"}</button>}
    {receive && order.status !== "received" && <ReceiveForm key={order.revision} order={order} busy={busy} onSave={async (...args) => {
      if (await save(...args)) setReceive(false);
    }} />}
    {order.drops.map(drop => (
      <div key={drop.id} className="space-y-2 border-t pt-2">
        <p>Drop {drop.reference} · {drop.deliveredDate}{order.method === "vendor" && ` · ${statusLabel[drop.costStatus || "awaitingReceipt"]}`}</p>
        {drop.invoiceId && <Link className="underline" to={`/company/sales/invoices/${drop.invoiceId}`}>Open invoice</Link>}
        {drop.lines?.filter(line => line.match).map(line => <p key={line.stockId}>{line.name} · expected {money(line.match.expectedUnitCostCents)} · receipt {money(line.match.actualUnitCostCents)}</p>)}
        {permissions?.purchasing && order.method === "vendor" && !["verified", "approved"].includes(drop.costStatus) && <>
          <button className={buttonClass} type="button" onClick={() => setMatching(matching === drop.id ? "" : drop.id)}>Match purchased items</button>
          {matching === drop.id && <MatchReceipt companyId={companyId} order={order} drop={drop} busy={busy} onSave={save} />}
        </>}
        {permissions?.finance && drop.costStatus === "costChanged" && <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
          event.preventDefault();
          const reason = new FormData(event.currentTarget).get("reason");
          save("reviewCost", { orderId: order.id, dropId: drop.id, reason });
        }}>
          <Field label="Cost review decision"><input className={inputClass} name="reason" maxLength={240} required /></Field>
          <button className={buttonClass} disabled={busy}>Release cost hold</button>
        </form>}
      </div>
    ))}
  </article>;
}

const OFFICE = {};
const ASSIGNED = { assignedOnly: true };
export function ChemicalDeliveries({ companyId, scope = OFFICE, compact = false }) {
  const { result, busy, error, save, refresh } = useDeliveries(companyId, scope);
  const [assigned, setAssigned] = useState(false);
  if (compact && !error && !result?.deliveries.length) return null;
  return <section className="space-y-3 rounded-lg bg-white p-4 text-sm">
    <header className="flex justify-between gap-3">
      <h2 className="text-lg font-semibold">Chemical deliveries</h2>
      <button className={buttonClass} onClick={refresh}>Refresh</button>
    </header>
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {result?.permissions?.dispatch && <DispatchForm companyId={companyId} requests={result.requests} busy={busy} onSave={save} />}
    {result && !result.deliveries.length && <p>No deliveries to show.</p>}
    {result?.deliveries.map(order => <DeliveryCard key={order.id} companyId={companyId} order={order} permissions={result.permissions} busy={busy} save={save} />)}
    {!compact && scope === OFFICE && !result?.permissions?.dispatch &&
      <button className={buttonClass} onClick={() => setAssigned(!assigned)}>My assigned deliveries</button>}
    {assigned && <ChemicalDeliveries companyId={companyId} scope={ASSIGNED} compact />}
  </section>;
}

export function ChemicalDeliveryPolicy({ companyId, scope }) {
  const [products, setProducts] = useState([]);
  const dosages = useCompanyList(companyId, "settings/dosages/dosages");
  const { result, busy, error, save } = useDeliveries(companyId, scope, "getPolicy");
  const [edits, setEdits] = useState(null);
  useEffect(() => {
    let active = true;
    getDocs(productCatalogCollectionRef(db, companyId)).then(snapshot => {
      if (active) setProducts(snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id })).filter(row => row.active !== false && !row.archived));
    }).catch(() => { if (active) setProducts([]); });
    return () => { active = false; };
  }, [companyId]);
  const rules = edits || result?.policy?.rules || [];
  const edit = (index, patch) => setEdits(rules.map((row, current) => index === current ? { ...row, ...patch } : row));
  return <details className="space-y-3 rounded border p-4">
    <summary className="cursor-pointer font-semibold">Chemical delivery billing</summary>
    {error && <p role="alert">{error}</p>}
    {dosages.error && <p role="alert">{dosages.error}</p>}
    {result && <form onSubmit={async event => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      if (await save("setPolicy", { products: rules, timing: values.get("timing"), autoSend: values.get("autoSend") === "on" })) setEdits(null);
    }} className="space-y-3">
      <Field label="Bill delivery charges">
        <select className={inputClass} name="timing" defaultValue={result.policy?.timing || "monthly"}>
          <option value="monthly">Next regular invoice</option><option value="immediate">Invoice on delivery</option>
        </select>
      </Field>
      <label className="flex items-center gap-2"><input name="autoSend" type="checkbox" defaultChecked={result.autoSend} />
        Auto-send separate delivery invoices after cost verification for this company
      </label>
      {rules.map((row, index) => (
        <fieldset key={index} className="space-y-2 rounded border p-3">
          <Field label="Catalog product">
            <select className={inputClass} value={row.productId} onChange={event => edit(index, { productId: event.target.value })} required>
              <option value="">Choose product</option>
              {products.map(product => <option key={product.id} value={product.id}>{getProductDisplayName(product)}</option>)}
            </select>
          </Field>
          <Field label="Billing method">
            <select className={inputClass} value={row.mode} onChange={event => edit(index, { mode: event.target.value })}>
              <option value="delivery">Delivery</option><option value="usage">Existing usage billing</option><option value="included">Included</option>
            </select>
          </Field>
          <Field label="Related dosage templates">
            <select className={inputClass} multiple value={row.dosageIds} required={row.mode === "delivery"}
              onChange={event => edit(index, { dosageIds: Array.from(event.target.selectedOptions, option => option.value) })}>
              {dosages.values.map(dose => <option key={dose.id} value={dose.id}>{dose.name || dose.id}</option>)}
            </select>
          </Field>
          <button type="button" className={buttonClass} onClick={() => setEdits(rules.filter((_, current) => current !== index))}>Remove product</button>
        </fieldset>
      ))}
      <button type="button" className={buttonClass} onClick={() => setEdits([...rules, { productId: "", mode: "delivery", dosageIds: [] }])}>Add chemical</button>
      <button className={buttonClass} disabled={busy}>Save delivery billing</button>
    </form>}
  </details>;
}

export default function ChemicalDeliveriesPage() {
  const { recentlySelectedCompany } = useContext(Context);
  return recentlySelectedCompany ? <ChemicalDeliveries key={recentlySelectedCompany} companyId={recentlySelectedCompany} /> : null;
}

export function ChemicalDeliveriesAtStop({ companyId, stopId }) {
  const scope = useMemo(() => ({ stopId }), [stopId]);
  return <ChemicalDeliveries companyId={companyId} scope={scope} compact />;
}

export function AgreementChemicalDeliveryPolicy({ companyId, agreementId }) {
  const scope = useMemo(() => ({ agreementId }), [agreementId]);
  return <ChemicalDeliveryPolicy companyId={companyId} scope={scope} />;
}
