import React from "react";
import { Link } from "react-router-dom";
import useFeatureFlagDocument from "../../../hooks/useFeatureFlagDocument";
import { APP_LIVE_FEATURE_FLAG_ID } from "../../../utils/models/FeatureFlag";
import AppLaunchCountdown from "../../components/AppLaunchCountdown";

export default function CompanyCreationInfo() {
  const { loaded, enabled, releaseDate } = useFeatureFlagDocument(APP_LIVE_FEATURE_FLAG_ID);

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-10 sm:px-6">
      <div className="mx-auto max-w-2xl">
        <Link to="/company/selector" className="text-sm font-medium text-blue-700 hover:underline">Back to company selection</Link>
        {loaded && enabled ? (
          <section className="mt-4 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
            <h1 className="text-2xl font-semibold text-slate-950">Set up your company</h1>
            <p className="mt-3 text-sm leading-6 text-slate-600">
              Create a company on the Free plan, review the prebuilt options, and choose whether to import your existing customer data. The Company Setup Guide will help you continue through service, routing, and billing.
            </p>
            <Link to="/company/create-new" className="mt-5 inline-flex rounded-md bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800">
              Start company setup
            </Link>
          </section>
        ) : (
          <div className="mt-4">
            <AppLaunchCountdown
              loading={!loaded}
              releaseDate={releaseDate}
              title="Company creation opens soon"
              body="New company setup is paused until Drip Drop goes live."
            />
          </div>
        )}
      </div>
    </main>
  );
}
