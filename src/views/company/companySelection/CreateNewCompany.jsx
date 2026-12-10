import React, { useContext, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { getFunctions, httpsCallable } from "firebase/functions";
import Select from "react-select";
import toast from "react-hot-toast";
import { Context } from "../../../context/AuthContext";
import useFeatureFlagDocument from "../../../hooks/useFeatureFlagDocument";
import { APP_LIVE_FEATURE_FLAG_ID } from "../../../utils/models/FeatureFlag";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import { firebaseEnvironment } from "../../../utils/config";
import AddressAutocomplete from "../../components/AddressAutocomplete";
import AppLaunchCountdown from "../../components/AppLaunchCountdown";
import {
  COMPANY_SETUP_GUIDE_PATH,
  companyStarterOptions,
  defaultCompanyStarterOptions,
} from "../setup/companyStartupOptions";
import { DEFAULT_MOCK_HISTORY_DAYS, DevMockDataOptions } from "../setup/DevMockDataOptions";

const availableServices = [
  { value: "pool_cleaning", label: "Pool Cleaning" },
  { value: "equipment_repair", label: "Equipment Repair" },
  { value: "chemical_balancing", label: "Chemical Balancing" },
  { value: "leak_detection", label: "Leak Detection" },
  { value: "pool_inspection", label: "Pool Inspection" },
];

const setupPaths = [
  { id: "defaults", label: "Start with prebuilt options", description: "Use Drip Drop templates and add customers as you go." },
  { id: "import", label: "Import existing data", description: "Start with a customer export or a spreadsheet. Review the rows in the Setup Guide before importing." },
];

const inputClass = "mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-200";
const emptyAddress = { streetAddress: "", city: "", state: "", zipCode: "" };

function CompanyField({ label, name, value, onChange, ...inputProps }) {
  return (
    <label className="block text-sm font-medium text-slate-700">
      {label}
      <input {...inputProps} name={name} value={value} onChange={onChange} className={inputClass} />
    </label>
  );
}

export default function CreateNewCompany() {
  const { user, dataBaseUser, setRecentlySelectedCompany, setRecentlySelectedCompanyName } = useContext(Context);
  const navigate = useNavigate();
  const { loaded, enabled, releaseDate } = useFeatureFlagDocument(APP_LIVE_FEATURE_FLAG_ID);
  const showDevMockData = firebaseEnvironment === "development";

  const [profile, setProfile] = useState({
    name: "", phoneNumber: "", email: user?.email || "", websiteURL: "", yelpURL: "", serviceZipCodes: "",
  });
  const [services, setServices] = useState([]);
  const [selectedAddress, setSelectedAddress] = useState(null);
  const [manualAddress, setManualAddress] = useState(emptyAddress);
  const [useManualAddress, setUseManualAddress] = useState(false);
  const [mode, setMode] = useState("defaults");
  const [defaults, setDefaults] = useState(defaultCompanyStarterOptions);
  const [preloadMockData, setPreloadMockData] = useState(false);
  const [mockDays, setMockDays] = useState(DEFAULT_MOCK_HISTORY_DAYS);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const previousAttempt = useRef(null);
  const submitting = useRef(false);

  const updateProfile = ({ target: { name, value } }) => {
    setProfile((current) => ({ ...current, [name]: value }));
  };

  const updateManualAddress = ({ target: { name, value } }) => {
    setManualAddress((current) => ({ ...current, [name]: value }));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (submitting.current || !loaded || !enabled) return;

    const companyName = profile.name.trim();
    const address = useManualAddress
      ? Object.fromEntries(Object.entries(manualAddress).map(([key, value]) => [key, value.trim()]))
      : selectedAddress;
    if (!companyName || !address?.streetAddress || !address.city || !address.state || !address.zipCode) {
      setError("Enter a company name and a complete address. You can select an address suggestion or enter it manually.");
      return;
    }

    submitting.current = true;
    setLoading(true);
    setError("");
    try {
      const payload = {
        ownerId: user.uid,
        ownerName: [dataBaseUser?.firstName, dataBaseUser?.lastName].filter(Boolean).join(" "),
        companyName,
        address,
        email: profile.email.trim(),
        phoneNumber: profile.phoneNumber.trim(),
        zipCodes: profile.serviceZipCodes.split(",").map((zip) => zip.trim()).filter(Boolean),
        services: services.map(({ value }) => value),
        websiteURL: profile.websiteURL.trim(),
        yelpURL: profile.yelpURL.trim(),
        startupOptions: { mode, defaults },
        ...(showDevMockData && preloadMockData ? { devMockData: { days: Number(mockDays) } } : {}),
      };
      const signature = JSON.stringify(payload);
      if (previousAttempt.current?.signature !== signature) {
        previousAttempt.current = { signature, requestId: crypto.randomUUID() };
      }
      const createCompany = httpsCallable(getFunctions(), "createCompanyAfterSignUp", { timeout: 120000 });
      const result = await createCompany({ ...payload, requestId: previousAttempt.current.requestId });
      const companyId = result?.data?.companyId;
      if (!companyId) throw new Error("Company ID was not returned.");

      setRecentlySelectedCompanyName(companyName);
      setRecentlySelectedCompany(companyId);
      if (result.data.devMockData) toast.success(`Mock company data loaded for ${result.data.devMockData.days} days.`);
      navigate(COMPANY_SETUP_GUIDE_PATH, { replace: true });
    } catch (err) {
      const canShowDetails = ["functions/invalid-argument", "functions/failed-precondition"].includes(err.code);
      setError(userFacingErrorMessage(err, canShowDetails ? err.message : "Could not finish creating your company. Please try again."));
    } finally {
      submitting.current = false;
      setLoading(false);
    }
  };

  if (!loaded || !enabled) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-12 sm:px-6">
        <AppLaunchCountdown
          loading={!loaded}
          releaseDate={releaseDate}
          title="Company creation opens soon"
          body="New company setup is paused until Drip Drop goes live. You can still select an existing company or redeem an invite."
        />
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 sm:px-6 sm:py-12">
      <div className="mx-auto max-w-5xl">
        <Link to="/company/selector" className="text-sm font-medium text-blue-700 hover:underline">Back to company selection</Link>
        <h1 className="mt-4 text-3xl font-semibold tracking-tight text-slate-950">Create your company</h1>
        <p className="mt-2 text-sm text-slate-600">Your company starts on the Free plan. Continue in the Company Setup Guide after creation.</p>

        <form onSubmit={handleSubmit} className="mt-6">
          <fieldset disabled={loading} className="grid min-w-0 items-start gap-5 lg:grid-cols-2">
            <section aria-labelledby="company-profile-title" className="min-w-0 rounded-lg border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
              <h2 id="company-profile-title" className="text-lg font-semibold text-slate-950">Company profile</h2>
              <div className="mt-4 space-y-4">
                <CompanyField label="Company name" name="name" value={profile.name} onChange={updateProfile} required autoComplete="organization" />
                <div>
                  <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-sm">
                    <label htmlFor="company-address" className="font-medium text-slate-700">Company address</label>
                    <button
                      type="button"
                      onClick={() => { setUseManualAddress(!useManualAddress); setSelectedAddress(null); }}
                      className="font-medium text-blue-700 hover:underline"
                    >
                      {useManualAddress ? "Search for an address" : "Enter address manually"}
                    </button>
                  </div>
                  {useManualAddress ? (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="sm:col-span-2">
                        <CompanyField label="Street address" name="streetAddress" id="company-address" value={manualAddress.streetAddress} onChange={updateManualAddress} required autoComplete="street-address" />
                      </div>
                      <CompanyField label="City" name="city" value={manualAddress.city} onChange={updateManualAddress} required autoComplete="address-level2" />
                      <CompanyField label="State" name="state" value={manualAddress.state} onChange={updateManualAddress} required autoComplete="address-level1" />
                      <CompanyField label="ZIP code" name="zipCode" value={manualAddress.zipCode} onChange={updateManualAddress} required autoComplete="postal-code" />
                    </div>
                  ) : (
                    <AddressAutocomplete inputId="company-address" onAddressSelect={setSelectedAddress} onAddressEdit={() => setSelectedAddress(null)} placeholder="Search for a street address" customClasses="block w-full rounded-md border border-slate-300 bg-white py-2 pl-10 pr-3 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-200" />
                  )}
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <CompanyField label="Business phone" type="tel" name="phoneNumber" value={profile.phoneNumber} onChange={updateProfile} required autoComplete="tel" />
                  <CompanyField label="Business email" type="email" name="email" value={profile.email} onChange={updateProfile} required autoComplete="email" />
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <CompanyField label="Website URL (optional)" type="url" name="websiteURL" value={profile.websiteURL} onChange={updateProfile} />
                  <CompanyField label="Yelp URL (optional)" type="url" name="yelpURL" value={profile.yelpURL} onChange={updateProfile} />
                </div>
                <details className="rounded-md border border-slate-200 px-3 py-2.5">
                  <summary className="cursor-pointer text-sm font-medium text-slate-700">Service area and services</summary>
                  <div className="mt-3 space-y-3">
                    <CompanyField label="Service ZIP codes (comma-separated)" name="serviceZipCodes" value={profile.serviceZipCodes} onChange={updateProfile} />
                    <div>
                      <label htmlFor="company-services" className="block text-sm font-medium text-slate-700">Services offered</label>
                      <Select inputId="company-services" isMulti options={availableServices} value={services} onChange={(value) => setServices(value || [])} className="mt-1 text-sm" />
                    </div>
                  </div>
                </details>
              </div>
            </section>

            <section aria-labelledby="startup-options-title" className="min-w-0 rounded-lg border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
              <h2 id="startup-options-title" className="text-lg font-semibold text-slate-950">How do you want to get started?</h2>
              <div role="radiogroup" aria-labelledby="startup-options-title" className="mt-4 grid gap-2">
                {setupPaths.map(({ id, label, description }) => (
                  <label key={id} className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 ${mode === id ? "border-blue-500 bg-blue-50" : "border-slate-200"}`}>
                    <input type="radio" name="setup-mode" value={id} checked={mode === id} onChange={() => setMode(id)} className="mt-0.5 h-4 w-4 accent-blue-700" />
                    <span>
                      <span className="block text-sm font-semibold text-slate-950">{label}</span>
                      <span className="mt-0.5 block text-sm leading-5 text-slate-600">{description}</span>
                    </span>
                  </label>
                ))}
              </div>
              <h3 id="prebuilt-options-title" className="mt-5 text-sm font-semibold text-slate-950">Prebuilt options to include</h3>
              <div role="group" aria-labelledby="prebuilt-options-title" className="mt-2 divide-y divide-slate-100">
                {companyStarterOptions.map(({ id, label, description }) => (
                  <label key={id} className="flex cursor-pointer items-start gap-3 py-2.5">
                    <input type="checkbox" checked={defaults[id]} onChange={(event) => {
                      const checked = event.target.checked;
                      setDefaults((current) => ({ ...current, [id]: checked }));
                    }} className="mt-0.5 h-4 w-4 accent-blue-700" />
                    <span>
                      <span className="block text-sm font-medium text-slate-900">{label}</span>
                      <span className="mt-0.5 block text-xs leading-5 text-slate-600">{description}</span>
                    </span>
                  </label>
                ))}
              </div>
              <p className="mt-3 border-t border-slate-200 pt-3 text-xs leading-5 text-slate-600">
                Every workspace includes an owner account, team roles, a customer pipeline, and service report settings. The Setup Guide covers customer records, routing, and billing.
              </p>
            </section>
          </fieldset>
          {showDevMockData && (
            <div className="mt-5">
              <DevMockDataOptions days={mockDays} onDaysChange={setMockDays} showDays={preloadMockData} disabled={loading}>
                <label className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <input type="checkbox" checked={preloadMockData} disabled={loading} onChange={(event) => setPreloadMockData(event.target.checked)} />
                  Preload this company with mock data
                </label>
              </DevMockDataOptions>
            </div>
          )}
          <div className="mt-5 flex flex-col items-start gap-3 sm:items-end">
            {error && <p role="alert" className="rounded-md bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</p>}
            <button type="submit" disabled={loading} className="w-full rounded-md bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60 sm:w-auto">
              {loading ? "Creating company…" : "Create company and open guide"}
            </button>
          </div>
        </form>
      </div>
    </main>
  );
}
