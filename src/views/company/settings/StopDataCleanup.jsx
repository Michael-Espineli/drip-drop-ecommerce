import React, { useContext, useEffect, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { httpsCallable } from "firebase/functions";
import Select from "react-select";
import { Context } from "../../../context/AuthContext";
import { functions } from "../../../utils/config";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import { canCleanUpStopData, STOP_DATA_PATH } from "./stopDataCleanupAccess";

const primaryButton = "rounded-md bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50";
const secondaryButton = "rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50";
const dangerButton = "rounded-md bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-50";

const countLabel = ({ readings, dosages }) =>
  `${readings} ${readings === 1 ? "reading" : "readings"} and ${dosages} ${dosages === 1 ? "dosage" : "dosages"}`;

const runCleanup = async (companyId, action, input = {}) => {
  const result = await httpsCallable(functions, "manageStopDataCleanup", { timeout: 125000 })({
    companyId, action, ...input,
  });
  return result.data;
};

function DuplicateItems({ title, items, formatTime }) {
  if (!items.length) return null;
  return (
    <div>
      <h3 className="mb-1 text-sm font-semibold text-slate-900">{title}</h3>
      <ul className="space-y-1 text-sm text-slate-700">
        {items.map((item, index) => (
          <li key={index}>
            <span className="font-medium">{[item.name, item.amount, item.unit].filter(Boolean).join(" ")}</span>
            <span className="ml-2 text-slate-600">
              Kept in {item.keptSource}{item.keptTime ? ` at ${formatTime(item.keptTime)}` : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CleanupScreen({ companyId }) {
  const [locationOptions, setLocationOptions] = useState([]);
  const [locationLoading, setLocationLoading] = useState(true);
  const [locationError, setLocationError] = useState("");
  const [locationAttempt, setLocationAttempt] = useState(0);
  const [location, setLocation] = useState(null);
  const [preview, setPreview] = useState(null);
  const [selected, setSelected] = useState([]);
  const [busy, setBusy] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    setLocationLoading(true);
    setLocationError("");
    runCleanup(companyId, "locations").then(({ locations }) => {
      if (active) setLocationOptions(locations.map(({ id, label }) => ({ value: id, label })));
    }).catch(error => {
      if (active) setLocationError(userFacingErrorMessage(error, "Could not load service locations."));
    }).finally(() => {
      if (active) setLocationLoading(false);
    });
    return () => { active = false; };
  }, [companyId, locationAttempt]);

  function changeLocation(option) {
    setLocation(option);
    setPreview(null);
    setSelected([]);
    setError("");
    setNotice("");
  }

  async function scan() {
    setBusy("preview");
    setError("");
    setNotice("");
    setPreview(null);
    setSelected([]);
    try {
      setPreview(await runCleanup(companyId, "preview", { locationId: location.value }));
    } catch (error) {
      setError(userFacingErrorMessage(error, "Could not preview duplicates. Try again."));
    } finally {
      setBusy("");
    }
  }

  async function remove() {
    setBusy("remove");
    setConfirming(false);
    setError("");
    setNotice("");
    try {
      const result = await runCleanup(companyId, "remove", { locationId: location.value, tokens: selected });
      setNotice(`Removed ${countLabel(result)} from Skimmer history.`);
    } catch (error) {
      setError(userFacingErrorMessage(error, error.code === "functions/failed-precondition"
        ? "Stop data changed. Preview the duplicates again before removing them."
        : "Could not confirm the removal. Preview the duplicates again to check the current stop data."));
    } finally {
      setPreview(null);
      setSelected([]);
      setBusy("");
    }
  }

  const candidates = preview?.candidates || [];
  const selectedCounts = candidates.filter(candidate => selected.includes(candidate.token)).reduce((counts, candidate) => ({
    readings: counts.readings + candidate.readings.length,
    dosages: counts.dosages + candidate.dosages.length,
  }), { readings: 0, dosages: 0 });
  const timeFormatter = preview && new Intl.DateTimeFormat("en-US", {
    timeZone: preview.timeZone, hour: "numeric", minute: "2-digit",
  });
  const formatTime = value => timeFormatter.format(new Date(value));
  const locked = Boolean(busy || confirming);

  return (
    <main className="min-h-screen space-y-5 bg-slate-50 px-2 py-6 text-slate-900 sm:px-3 lg:px-4">
      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <Link to={STOP_DATA_PATH} className="mb-3 inline-block text-sm font-semibold text-slate-600 hover:text-slate-900">
          Back to Stop Data
        </Link>
        <h1 className="text-3xl font-bold text-slate-950">Clean up duplicate readings and dosages</h1>
        <p className="mt-2 max-w-3xl text-sm text-slate-600">
          Find matching Skimmer entries at a Murdock Pool Service location. The preview shows which entries
          you can remove and where a copy will be kept. Matches use the pool, service day, reading or chemical, amount, and unit.
          Service visits and notes stay in the history.
        </p>
        <form className="mt-5 flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); if (location && !locked) scan(); }}>
          <div className="w-full sm:max-w-lg">
            <label htmlFor="stop-data-cleanup-location" className="mb-1 block text-sm font-semibold">Service location</label>
            <Select
              inputId="stop-data-cleanup-location"
              placeholder="Search by customer or address"
              options={locationOptions}
              value={location}
              onChange={changeLocation}
              isClearable
              isLoading={locationLoading}
              isDisabled={locked || Boolean(locationError)}
            />
          </div>
          <button type="submit" className={primaryButton} disabled={!location || locked}>
            {busy === "preview" ? "Checking for duplicates…" : "Preview duplicates"}
          </button>
        </form>
        {locationError && (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <p role="alert" className="text-sm text-red-700">{locationError}</p>
            <button type="button" className={secondaryButton} onClick={() => setLocationAttempt(attempt => attempt + 1)}>
              Retry
            </button>
          </div>
        )}
      </section>

      {error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800">{error}</p>}
      {notice && <p role="status" className="rounded-md border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">{notice}</p>}
      {preview && !candidates.length && (
        <p role="status" className="rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-700">
          No clear matches were found for this location.
        </p>
      )}
      {candidates.length > 0 && (
        <section className="rounded-lg border border-slate-200 bg-white shadow-sm" aria-labelledby="cleanup-results">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-4">
            <div>
              <h2 id="cleanup-results" className="text-lg font-bold">{candidates.length} matching Skimmer {candidates.length === 1 ? "record" : "records"}</h2>
              <p className="text-sm text-slate-600">Select the records whose listed entries you want to remove.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button" className={secondaryButton} disabled={locked}
                onClick={() => setSelected(selected.length ? [] : candidates.slice(0, preview.maxRemovals).map(item => item.token))}
              >
                {selected.length ? "Clear selection" : candidates.length > preview.maxRemovals ? `Select first ${preview.maxRemovals}` : "Select all"}
              </button>
              <button
                type="button" className={dangerButton} disabled={!selected.length || locked}
                onClick={() => setConfirming(true)}
              >
                {busy === "remove" ? "Removing duplicates…" : `Remove selected (${selected.length})`}
              </button>
            </div>
          </div>
          {confirming && (
            <div className="space-y-3 border-b border-red-200 bg-red-50 p-4" role="group" aria-labelledby="cleanup-confirm">
              <p id="cleanup-confirm" className="text-sm font-semibold text-red-900">
                Permanently remove {countLabel(selectedCounts)} from the selected Skimmer records?
              </p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={secondaryButton} onClick={() => setConfirming(false)}>Cancel</button>
                <button type="button" className={dangerButton} onClick={remove}>Confirm removal</button>
              </div>
            </div>
          )}
          <ul className="divide-y divide-slate-200">
            {candidates.map(candidate => {
              const checked = selected.includes(candidate.token);
              return (
                <li key={candidate.token} className="grid items-start gap-4 p-4 md:grid-cols-[minmax(180px,1fr)_2fr]">
                  <label className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      className="mt-1 h-4 w-4 accent-cyan-700"
                      checked={checked}
                      disabled={locked || (!checked && selected.length >= preview.maxRemovals)}
                      onChange={() => setSelected(current => checked
                        ? current.filter(token => token !== candidate.token) : [...current, candidate.token])}
                    />
                    <span className="min-w-0">
                      <span className="block font-semibold">{candidate.bodyName}</span>
                      <span className="block text-sm text-slate-600">{candidate.day} at {formatTime(candidate.importedTime)}</span>
                      {candidate.fileName && <span className="block break-words text-sm text-slate-600">{candidate.fileName}</span>}
                    </span>
                  </label>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <DuplicateItems title="Readings to remove" items={candidate.readings} formatTime={formatTime} />
                    <DuplicateItems title="Dosages to remove" items={candidate.dosages} formatTime={formatTime} />
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </main>
  );
}

export default function StopDataCleanup() {
  const { recentlySelectedCompany, hasCompanyPermission } = useContext(Context);
  if (!canCleanUpStopData(recentlySelectedCompany, hasCompanyPermission)) return <Navigate to={STOP_DATA_PATH} replace />;
  return <CleanupScreen key={recentlySelectedCompany} companyId={recentlySelectedCompany} />;
}
