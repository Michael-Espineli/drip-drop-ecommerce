import React, { useContext } from "react";
import { Context } from "../../../context/AuthContext";
import CustomerPipelineSettingsPanel from "./CustomerPipelineSettingsPanel";

export default function CustomerOnboardingPipelineSettings() {
  const { recentlySelectedCompany } = useContext(Context);

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-6 text-slate-950 sm:px-6 lg:px-8">
      <CustomerPipelineSettingsPanel companyId={recentlySelectedCompany} />
    </div>
  );
}
