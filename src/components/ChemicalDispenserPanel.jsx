import React, { useCallback, useEffect, useRef, useState } from "react";
import { getDocs } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { v4 as uuidv4 } from "uuid";
import { db, functions } from "../utils/config";
import { getProductDisplayName, isMergedCatalogRecord, productCatalogCollectionRef } from "../utils/productCatalog";
import { userFacingErrorMessage } from "../utils/permissionErrors";

const LEVELS = {
  empty: "Empty", quarter: "¼", half: "½", threeQuarters: "¾", full: "Full", unknown: "Unknown",
};
const MODES = { off: "Off", continuous: "Continuous", timer: "Timer" };
const CHEMICALS = { chlorine: "Chlorine", acid: "Acid", other: "Other" };
const FIELD = "block w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm";
const BUTTON = "rounded-md border border-slate-300 px-3 py-1.5 text-sm font-semibold disabled:opacity-50";

function SelectField({ label, name, options, defaultValue = "", onChange, blank = "Select…" }) {
  return (
    <label className="block text-sm">
      {label}
      <select className={FIELD} name={name} defaultValue={defaultValue} onChange={onChange}>
        {blank && <option value="">{blank}</option>}
        {Object.entries(options).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </label>
  );
}

function TextField({ label, name, defaultValue, type = "text", min, max, step, required = false, maxLength }) {
  return (
    <label className="block text-sm">
      {label}
      <input className={FIELD} name={name} type={type} defaultValue={defaultValue} min={min} max={max} step={step} required={required} maxLength={maxLength} />
    </label>
  );
}

const counts = values => Object.fromEntries(["full", "empty", "partial", "threshold"].map(key => [key, Number(values[key])]));
const submit = (event, handler) => {
  event.preventDefault();
  handler(Object.fromEntries(new FormData(event.currentTarget)));
};

function CountFields({ stock = {} }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      <TextField label="Full spares" name="full" type="number" min={0} max={10000} defaultValue={stock.full ?? 0} required />
      <TextField label="Empties" name="empty" type="number" min={0} max={10000} defaultValue={stock.empty ?? 0} required />
      <TextField label="Partial spares" name="partial" type="number" min={0} max={10000} defaultValue={stock.partial ?? 0} required />
      <TextField label="Low-supply threshold" name="threshold" type="number" min={0} max={10000} defaultValue={stock.threshold ?? 0} required />
    </div>
  );
}

function ConfigureDispenser({ companyId, sharedOptions, onSave, busy }) {
  const [chemical, setChemical] = useState("chlorine");
  const [shared, setShared] = useState("");
  const [size, setSize] = useState("53");
  const [catalog, setCatalog] = useState(null);
  const [catalogError, setCatalogError] = useState("");
  useEffect(() => {
    let active = true;
    getDocs(productCatalogCollectionRef(db, companyId))
      .then(snapshot => {
        if (!active) return;
        const entries = snapshot.docs.map(doc => [doc.id, doc.data()])
          .filter(([, row]) => row.active !== false && !row.archived && !isMergedCatalogRecord(row))
          .map(([id, row]) => [id, getProductDisplayName(row)])
          .sort((a, b) => a[1].localeCompare(b[1]));
        setCatalog(Object.fromEntries(entries));
      })
      .catch(error => {
        if (active) setCatalogError(userFacingErrorMessage(error, "Could not load catalog products."));
      });
    return () => { active = false; };
  }, [companyId]);

  const sharedChoices = Object.fromEntries(sharedOptions.filter(option => option.chemical === chemical)
    .map(option => [option.equipmentId, option.equipmentName]));
  return (
    <form className="space-y-3" onSubmit={event => submit(event, values => onSave("configure", {
      chemical,
      shareEquipmentId: shared,
      ...(shared ? {} : { ...counts(values), productId: values.productId, capacity: Number(size === "custom" ? values.customCapacity : size),
        level: values.level, connectedNow: values.connectedNow === "on" }),
    }))}>
      <SelectField label="Chemical" name="chemical" options={CHEMICALS} defaultValue={chemical} blank={null}
        onChange={event => { setChemical(event.target.value); setShared(""); }} />
      {Object.keys(sharedChoices).length > 0 && (
        <SelectField key={chemical} label="Drum connection" name="shared" options={sharedChoices} blank="Connect its own drum"
          onChange={event => setShared(event.target.value)} />
      )}
      {!shared && (
        <>
          {catalogError && <p role="alert">{catalogError}</p>}
          <SelectField label="Catalog product" name="productId" options={catalog || {}} blank={catalog ? "Choose a product" : "Loading products…"} />
          <SelectField label="Drum capacity" name="size" defaultValue={size} blank={null}
            options={{ 5: "5 gal", 15: "15 gal", 53: "53 gal", custom: "Custom" }} onChange={event => setSize(event.target.value)} />
          {size === "custom" && <TextField label="Gallons" name="customCapacity" type="number" min={0.01} max={10000} step={0.01} required />}
          <SelectField label="Connected drum level" name="level" options={LEVELS} defaultValue="unknown" blank={null} />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="connectedNow" /> This drum was just connected</label>
          <p className="text-sm text-slate-600">Enter opening spare counts for new stock. If this stock already exists, connecting another drum uses one full spare.</p>
          <CountFields />
        </>
      )}
      <button className={BUTTON} disabled={busy || (!shared && !catalog)}>Set up chemical dispenser</button>
    </form>
  );
}

const stamp = (ms, by) => ms ? `${new Date(ms).toLocaleString()}${by ? ` · ${by}` : ""}` : "";
const settingLabel = setting => setting
  ? [MODES[setting.mode], setting.timerValue, setting.timerScale].filter(Boolean).join(" · ")
  : "Unrecorded";

function DispenserHistory({ history }) {
  if (history.length === 0) return null;
  const recentSwaps = history.filter(entry => entry.action === "swap" && Number.isFinite(entry.durationMs)).map(entry => entry.durationMs).sort((a, b) => a - b);
  const middle = Math.floor(recentSwaps.length / 2);
  const duration = ms => new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(ms / 86400000);
  const median = recentSwaps.length % 2 ? recentSwaps[middle] : (recentSwaps[middle - 1] + recentSwaps[middle]) / 2;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-semibold">Recent dispenser history</summary>
      {recentSwaps.length > 0 && <p className="mt-2">Median time connected for {recentSwaps.length} recent {recentSwaps.length === 1 ? "drum" : "drums"} · {duration(median)} days</p>}
      <ul className="mt-2 space-y-1">
        {history.map(entry => (
          <li key={`${entry.id}-${entry.action}`}>
            {entry.action === "setting" ? `Setting · ${settingLabel(entry.setting)}` :
              entry.action === "swap" ? (Number.isFinite(entry.durationMs) ? `Drum swapped after ${duration(entry.durationMs)} days` : "Drum swapped") : `Level · ${LEVELS[entry.level]}`}
            <span className="text-slate-600"> · {stamp(entry.atMs, entry.recordedBy)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function DispenserCard({ dispenser, stopId, canEdit, busy, onSave }) {
  const { connection, stock, setting, openRequest } = dispenser;
  const [mode, setMode] = useState("");
  const [selectedAction, setSelectedAction] = useState("");
  const low = stock.full <= stock.threshold;
  const save = async (action, values) => {
    const saved = await onSave(action, {
      ...values, equipmentId: dispenser.equipmentId, stockRevision: stock.revision,
      dispenserRevision: dispenser.revision, connectionRevision: connection.revision,
    });
    if (saved) {
      setSelectedAction("");
      setMode("");
    }
  };
  return (
    <article className="space-y-3 rounded-md border border-slate-200 p-3 text-sm">
      <h4 className="font-semibold">{dispenser.equipmentName} · {CHEMICALS[dispenser.chemical]}</h4>
      <p>{stock.productName} · {stock.capacity} gal</p>
      <p>Estimated level · {LEVELS[connection.level]} <span className="text-slate-600">{stamp(connection.levelAtMs, connection.levelBy)}</span></p>
      <p>Setting · {settingLabel(setting)} <span className="text-slate-600">{stamp(setting?.atMs, setting?.recordedBy)}</span></p>
      <p>{stock.full} full · {stock.connected} connected · {stock.empty} empty · {stock.partial} partial · {stock.full + stock.connected + stock.empty + stock.partial} total on site</p>
      {openRequest
        ? <p className="font-semibold">Delivery requested · {openRequest.quantity} {openRequest.quantity === 1 ? "drum" : "drums"}{openRequest.note ? ` · ${openRequest.note}` : ""}</p>
        : low && <p className="font-semibold text-amber-800">Low supply · {stock.full === 0 ? "No full spares remain. Request a delivery." : "Consider requesting a delivery."}</p>}
      <div className="flex flex-wrap gap-2">
        {stopId && <button className={BUTTON} onClick={() => setSelectedAction("observe")}>Record level or setting</button>}
        {stopId && stock.full > 0 && <button className={BUTTON} onClick={() => setSelectedAction("swap")}>Swap drum</button>}
        {(stopId || canEdit) && !openRequest && <button className={BUTTON} onClick={() => setSelectedAction("request")}>Request delivery</button>}
        {canEdit && !stopId && <button className={BUTTON} onClick={() => setSelectedAction("adjust")}>Adjust site stock</button>}
        {canEdit && !stopId && openRequest?.status === "requested" && <button className={BUTTON} onClick={() => setSelectedAction("closeRequest")}>Close delivery request</button>}
      </div>
      {selectedAction === "observe" && (
        <form key={`observe-${dispenser.revision}-${connection.revision}`} className="space-y-2" onSubmit={event => submit(event, values => save("observe", {
          level: values.level || null, mode: values.mode || null, timerValue: values.timerValue, timerScale: values.timerScale,
        }))}>
          <SelectField label="Estimated level" name="level" options={LEVELS} blank="Leave unchanged" />
          <SelectField label="Setting" name="mode" options={MODES} blank="Leave unchanged" onChange={event => setMode(event.target.value)} />
          {mode === "timer" && <>
            <TextField label="Timer value" name="timerValue" maxLength={50} required />
            <TextField label="Unit or scale on device" name="timerScale" maxLength={40} />
          </>}
          <button className={BUTTON} disabled={busy}>Save observation</button>
        </form>
      )}
      {selectedAction === "swap" && stock.full > 0 && (
        <form className="space-y-2" onSubmit={event => submit(event, values => save("swap", values))}>
          <SelectField label="Old drum" name="disposition" options={{ empty: "Empty", partial: "Partial spare" }} />
          <SelectField label="New drum level" name="level" options={LEVELS} />
          <button className={BUTTON} disabled={busy}>Confirm drum swap</button>
        </form>
      )}
      {selectedAction === "request" && !openRequest && (
        <form className="space-y-2" onSubmit={event => submit(event, values => save("request", { quantity: Number(values.quantity), note: values.note }))}>
          <TextField label="Drums requested" type="number" name="quantity" min={1} max={10000} defaultValue={1} required />
          <TextField label="Note for office" name="note" maxLength={240} />
          <button className={BUTTON} disabled={busy}>Notify office</button>
        </form>
      )}
      {selectedAction === "adjust" && (
        <form key={stock.revision} className="space-y-2" onSubmit={event => submit(event, values => save("adjust", { ...counts(values), reason: values.reason }))}>
          <CountFields stock={stock} />
          <TextField label="Adjustment reason" name="reason" maxLength={240} required />
          <button className={BUTTON} disabled={busy}>Save stock count</button>
        </form>
      )}
      {selectedAction === "closeRequest" && openRequest && (
        <form className="space-y-2" onSubmit={event => submit(event, values => save("closeRequest", { deliveryRequestId: openRequest.id, reason: values.reason }))}>
          <TextField label="Close reason" name="reason" maxLength={240} required />
          <button className={BUTTON} disabled={busy}>Confirm close</button>
        </form>
      )}
      <DispenserHistory history={dispenser.history} />
    </article>
  );
}

export default function ChemicalDispenserPanel({ companyId, equipmentId, bodyOfWaterId, stopId, canEdit }) {
  const [details, setDetails] = useState(null);
  const [configure, setConfigure] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(null);
  const scope = useRef(null);
  const call = useCallback(async (action, values = {}) => {
    const payload = { companyId, action, ...(equipmentId && { equipmentId }), ...(bodyOfWaterId && { bodyOfWaterId }), ...(stopId && { stopId }), ...values };
    return (await httpsCallable(functions, "manageChemicalDispensers")(payload)).data;
  }, [companyId, equipmentId, bodyOfWaterId, stopId]);

  useEffect(() => {
    scope.current = call;
    call("get")
      .then(result => { if (scope.current === call) setDetails(result); })
      .catch(cause => { if (scope.current === call) setError(userFacingErrorMessage(cause, "Could not load chemical dispensers.")); });
    return () => { scope.current = null; };
  }, [call]);

  async function save(action, values) {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    const payload = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
    const signature = JSON.stringify([action, payload]);
    let saved = false;
    try {
      const requestId = pending.current?.signature === signature ? pending.current.requestId : uuidv4();
      pending.current = { signature, requestId };
      await call(action, { ...payload, requestId });
      if (scope.current !== call) return;
      saved = true;
      pending.current = null;
      setConfigure(false);
      setMessage("Saved.");
      const next = await call("get");
      if (scope.current === call) setDetails(next);
    } catch (cause) {
      if (scope.current !== call) return;
      setError(userFacingErrorMessage(cause, saved ? "Saved, but the current dispenser state could not load." : "Could not save the dispenser update."));
      if (cause.code === "functions/aborted") {
        try {
          const next = await call("get");
          if (scope.current === call) setDetails(next);
        } catch { /* Preserve the original error. */ }
      }
    } finally {
      if (scope.current === call) setBusy(false);
    }
    return saved;
  }

  if (!error && stopId && !details?.dispensers.length) return null;
  return (
    <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-4" aria-label="Chemical dispensers">
      <h3 className="font-semibold">Chemical dispensers</h3>
      {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
      {message && <p className="text-sm" role="status">{message}</p>}
      {details?.dispensers.map(dispenser => (
        <DispenserCard key={dispenser.equipmentId} dispenser={dispenser} stopId={stopId} canEdit={canEdit} busy={busy} onSave={save} />
      ))}
      {details && details.dispensers.length === 0 && canEdit && !stopId && (
        configure
          ? <ConfigureDispenser companyId={companyId} sharedOptions={details.sharedOptions} onSave={save} busy={busy} />
          : <button className={BUTTON} onClick={() => setConfigure(true)}>Set up as chemical dispenser</button>
      )}
    </section>
  );
}
