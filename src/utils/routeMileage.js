import { useContext, useEffect, useState } from "react";
import { doc, onSnapshot, updateDoc } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { Context } from "../context/AuthContext";
import { db, functions } from "./config";
import { COMPANY_WIDE_SETTINGS_DOC_ID } from "./companyWorkSettings";

const workerKey = (type) => String(type?.rawValue ?? type?.value ?? type ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
export const isRouteContractor = (type) => ["contractor", "independentcontractor"].includes(workerKey(type));

export const routeMileageMode = (workerType, requireEmployeeMileage, showContractorPrompts = true) => {
    if (workerKey(workerType) === "employee") return requireEmployeeMileage ? "required" : "optional";
    return isRouteContractor(workerType) && !showContractorPrompts ? "optional" : "prompt";
};

export const startReading = (route) => route.startMilage ?? route.startMileage ?? "";
export const endReading = (route) => route.endMilage ?? route.endMileage ?? "";
export const routeHasStarted = (route) => Boolean(route.startTime || route.finishedStops ||
    ["in progress", "traveling", "break", "on break"].includes(String(route.status).toLowerCase()));
export const routeHasClosed = (route) => Boolean(route.endTime || route.completedAt || route.completedDate ||
    (["finished", "completed"].includes(String(route.status).toLowerCase()) && endReading(route) !== ""));

const routeMileageCommand = async (companyId, action, fields) => {
    const response = await httpsCallable(functions, "updateRouteMileage")({
        companyId, action, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...fields,
    });
    return response.data;
};

export const updateRouteMileage = async (companyId, routeId, action, fields) =>
    (await routeMileageCommand(companyId, action, { routeId, ...fields })).route;

export const loadRouteVehicles = (companyId, routeId) => routeMileageCommand(companyId, "vehicles", { routeId });

export const savePersonalVehicle = async (companyId, personalVehicle) =>
    (await routeMileageCommand(companyId, "savePersonalVehicle", { personalVehicle })).personalVehicle;

export const routeVehicleSelection = (route) => route.vehicleSource === "Personal" ? "personal"
    : route.vehicalId ? `fleet:${route.vehicalId}` : "";

export const useRequireEmployeeRouteMileage = (companyId) => {
    const [policy, setPolicy] = useState(null);
    useEffect(() => {
        if (!companyId) return undefined;
        return onSnapshot(doc(db, "companies", companyId, "settings", COMPANY_WIDE_SETTINGS_DOC_ID),
            (snapshot) => setPolicy({ companyId, required: snapshot.data()?.requireEmployeeRouteMileage === true }),
            () => setPolicy({ companyId, required: false }));
    }, [companyId]);
    return policy?.companyId === companyId ? policy.required : null;
};

export const useRouteMileagePreference = () => {
    const { user, dataBaseUser, setDataBaseUser } = useContext(Context);
    const showPrompts = dataBaseUser?.settings?.promptForRouteMileage !== false;
    const [saving, setSaving] = useState(false);
    const save = async (value) => {
        if (!user?.uid || saving) return;
        setSaving(true);
        try {
            await updateDoc(doc(db, "users", user.uid), { "settings.promptForRouteMileage": value });
            setDataBaseUser?.((current) => current?.id && current.id !== user.uid ? current : current && ({
                ...current, settings: { ...current.settings, promptForRouteMileage: value },
            }));
        } finally {
            setSaving(false);
        }
    };
    return { showPrompts, saving, save };
};
