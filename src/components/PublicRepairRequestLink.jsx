import React, { useState } from "react";
import { Link } from "react-router-dom";
import { workspaceButtonClass } from "./workspace/workspaceStyles";

export default function PublicRepairRequestLink({ companyId }) {
  const [copyStatus, setCopyStatus] = useState("");
  if (!companyId) return null;
  const path = `/request-repair/${encodeURIComponent(companyId)}`;
  const buttonClass = workspaceButtonClass();

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${path}`);
      setCopyStatus("Link copied.");
    } catch {
      setCopyStatus("Couldn’t copy the link. Open the form and copy the address from your browser.");
    }
  };

  return (
    <div className="rounded-lg border border-blue-100 bg-blue-50 p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 className="font-semibold text-slate-900">External technician repair form</h2>
          <p className="mt-1 text-sm text-slate-600">Share this link with technicians. Pick an active company user and customer without logging in. Submissions appear under External Requests.</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <button type="button" onClick={copyLink} className={buttonClass}>Copy link</button>
          <Link to={path} target="_blank" rel="noopener noreferrer" className={buttonClass}>Open form</Link>
        </div>
      </div>
      <p role="status" className="mt-2 text-xs text-blue-800 empty:mt-0">{copyStatus}</p>
    </div>
  );
}
