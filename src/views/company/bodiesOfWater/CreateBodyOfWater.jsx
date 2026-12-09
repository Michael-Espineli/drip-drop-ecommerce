import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import React, { useContext, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
    arrayUnion,
    collection,
    doc,
    getDoc,
    getDocs,
    orderBy,
    query,
    runTransaction,
    where,
} from 'firebase/firestore';
import toast from 'react-hot-toast';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../../../utils/config';
import { Context } from '../../../context/AuthContext';
import useCompanyPermissions from '../../../hooks/useCompanyPermissions';
import EquipmentCatalogPicker from '../../components/equipment/EquipmentCatalogPicker';
import {
    buildEquipmentNickname,
    equipmentDefaultsToNeedsService,
} from '../../../utils/models/Equipment';
import { queueUniversalEquipmentSuggestion } from '../../../utils/universalEquipmentSuggestions';

const DEFAULT_EQUIPMENT = [
    {
        name: 'Pump 1',
        type: 'Pump',
        category: 'Pump',
        typeId: 'qr1d9eefis1VNdIyX6Xq',
        make: '',
        makeId: '',
        model: '',
        modelId: '',
        universalEquipmentId: '',
	        manualPdfLink: '',
	        needsService: false,
	        lastServiceDate: '',
	        serviceFrequency: '',
	        serviceFrequencyEvery: '',
	    },
    {
        name: 'Filter 1',
        type: 'Filter',
        category: 'Filter',
        typeId: 'BYpNgrzHyVjIMQFAiFyO',
        make: '',
        makeId: '',
        model: '',
        modelId: '',
        universalEquipmentId: '',
	        manualPdfLink: '',
	        needsService: true,
	        lastServiceDate: '',
	        serviceFrequency: 6,
	        serviceFrequencyEvery: 'Month',
	    },
];

const inputClass =
    'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100';
const WATER_TYPE_OPTIONS = ['Fresh Water', 'Salt Water'];

const dateInputToLocalDate = (value) => {
    if (!value) return null;
    const [year, month, day] = String(value).split('-').map(Number);
    if (!year || !month || !day) return null;

    return new Date(year, month - 1, day);
};

const formatDateInput = (value) => {
    if (!value) return '';
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '';

    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

const computeNextServiceDate = (lastServiceDate, serviceFrequency, serviceFrequencyEvery) => {
    if (!lastServiceDate) return null;

    const amount = Number(serviceFrequency);
    if (!Number.isFinite(amount) || amount <= 0) return null;

    const next = new Date(lastServiceDate);
    if (Number.isNaN(next.getTime())) return null;

    if (serviceFrequencyEvery === 'Day') next.setDate(next.getDate() + amount);
    else if (serviceFrequencyEvery === 'Week') next.setDate(next.getDate() + (amount * 7));
    else if (serviceFrequencyEvery === 'Month') next.setMonth(next.getMonth() + amount);
    else if (serviceFrequencyEvery === 'Year') next.setFullYear(next.getFullYear() + amount);
    else return null;

    return next;
};

const getEquipmentNextServiceDateInput = (equipment = {}) => (
    formatDateInput(computeNextServiceDate(
        dateInputToLocalDate(equipment.lastServiceDate),
        equipment.serviceFrequency,
        equipment.serviceFrequencyEvery || 'Month'
    ))
);

const Field = ({ label, children }) => (
    <label className="space-y-1">
        <span className="block text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</span>
        {children}
    </label>
);

const CreateBodyOfWater = () => {
    const { customerId: customerIdParam, serviceLocationId: serviceLocationIdParam } = useParams();
    const { recentlySelectedCompany, recentlySelectedCompanyName, user } = useContext(Context);
    const { can, requirePermission } = useCompanyPermissions();
    const navigate = useNavigate();

    const [customers, setCustomers] = useState([]);
    const [locations, setLocations] = useState([]);
    const [selectedCustomerId, setSelectedCustomerId] = useState(customerIdParam || '');
    const [selectedLocationId, setSelectedLocationId] = useState(serviceLocationIdParam || '');
    const [selectedCustomer, setSelectedCustomer] = useState(null);
    const [selectedLocation, setSelectedLocation] = useState(null);

    const [name, setName] = useState('Main');
    const [gallons, setGallons] = useState('16000');
    const [material, setMaterial] = useState('Plaster');
    const [shape, setShape] = useState('');
    const [waterType, setWaterType] = useState('Fresh Water');
    const [lastFilled, setLastFilled] = useState(new Date().toISOString().split('T')[0]);
    const [notes, setNotes] = useState('');
    const [createDefaultEquipment, setCreateDefaultEquipment] = useState(true);
    const [defaultEquipment, setDefaultEquipment] = useState(DEFAULT_EQUIPMENT);
    const [loading, setLoading] = useState(false);
    const [contextLoading, setContextLoading] = useState(true);
    const canCreateEquipment = can('62');
    const includeDefaultEquipment = canCreateEquipment && createDefaultEquipment;

    const customerName = useMemo(() => {
        if (selectedCustomer?.displayAsCompany) return selectedCustomer.companyName || 'Customer';
        const fullName = `${selectedCustomer?.firstName || ''} ${selectedCustomer?.lastName || ''}`.trim();
        return fullName || selectedLocation?.customerName || 'Customer';
    }, [selectedCustomer, selectedLocation]);

    useEffect(() => {
        const loadCustomers = async () => {
            if (!recentlySelectedCompany || customerIdParam) return;

            const customersQuery = query(
                collection(db, 'companies', recentlySelectedCompany, 'customers'),
                where('active', '==', true),
                orderBy('firstName')
            );
            const snapshot = await getDocs(customersQuery);
            setCustomers(snapshot.docs.map((customerDoc) => ({
                id: customerDoc.id,
                ...customerDoc.data(),
            })));
        };

        loadCustomers();
    }, [customerIdParam, recentlySelectedCompany]);

    useEffect(() => {
        let active = true;
        const loadContext = async () => {
            if (!recentlySelectedCompany) return;
            setContextLoading(true);

            try {
                if (selectedCustomerId) {
                    const customerSnap = await getDoc(doc(db, 'companies', recentlySelectedCompany, 'customers', selectedCustomerId));
                    if (!active) return;
                    setSelectedCustomer(customerSnap.exists() ? { ...customerSnap.data(), id: customerSnap.id } : null);
                } else {
                    setSelectedCustomer(null);
                }

                if (selectedCustomerId && !serviceLocationIdParam) {
                    const locationsQuery = query(
                        collection(db, 'companies', recentlySelectedCompany, 'serviceLocations'),
                        where('customerId', '==', selectedCustomerId)
                    );
                    const snapshot = await getDocs(locationsQuery);
                    if (!active) return;
                    const nextLocations = snapshot.docs.map((locationDoc) => ({
                        ...locationDoc.data(),
                        id: locationDoc.id,
                    }));
                    setLocations(nextLocations);

                    if (!selectedLocationId && nextLocations.length > 0) {
                        setSelectedLocationId(nextLocations[0].id);
                    }
                } else {
                    setLocations([]);
                }

                if (selectedLocationId) {
                    const locationSnap = await getDoc(doc(db, 'companies', recentlySelectedCompany, 'serviceLocations', selectedLocationId));
                    if (!active) return;
                    setSelectedLocation(locationSnap.exists() ? { ...locationSnap.data(), id: locationSnap.id } : null);
                } else {
                    setSelectedLocation(null);
                }
            } catch (error) {
                if (!active) return;
                setSelectedCustomer(null);
                setSelectedLocation(null);
                console.error(error);
                toast.error(userFacingErrorMessage(error, 'Unable to load customer/location context.'));
            } finally {
                if (active) setContextLoading(false);
            }
        };

        loadContext();
        return () => { active = false; };
    }, [recentlySelectedCompany, selectedCustomerId, selectedLocationId, serviceLocationIdParam]);

    const handleCreate = async (e) => {
        e.preventDefault();
        if (loading || contextLoading) return;
        if (!requirePermission('52', 'create bodies of water')) return;

        if (!recentlySelectedCompany) {
            toast.error('No company selected.');
            return;
        }

        if (selectedCustomer?.id !== selectedCustomerId || selectedLocation?.id !== selectedLocationId
            || selectedLocation?.customerId !== selectedCustomerId) {
            toast.error('Select a valid service location for this customer.');
            return;
        }

        if (!name.trim()) {
            toast.error('Body of water name is required.');
            return;
        }

        setLoading(true);
        const toastId = toast.loading('Creating body of water...');

        try {
            const bodyOfWaterId = `com_bow_${uuidv4()}`;
            const serviceLocationRef = doc(db, 'companies', recentlySelectedCompany, 'serviceLocations', selectedLocationId);

            const bodyOfWater = {
                id: bodyOfWaterId,
                name: name.trim(),
                gallons,
                material,
                shape,
                waterType,
                notes,
                customerId: selectedCustomerId,
                serviceLocationId: selectedLocationId,
                lastFilled: lastFilled ? new Date(lastFilled) : new Date(),
                photoUrls: [],
                isActive: true,
            };

            const equipmentPayloads = [];
            for (const equipment of includeDefaultEquipment ? defaultEquipment : []) {
                const equipmentId = `com_equ_${uuidv4()}`;
                const finalNeedsService = !!equipment.needsService || equipmentDefaultsToNeedsService(equipment);
                const lastServiceDate = finalNeedsService ? dateInputToLocalDate(equipment.lastServiceDate) : null;
                const serviceFrequency = finalNeedsService ? Number(equipment.serviceFrequency) : null;
                const serviceFrequencyEvery = finalNeedsService ? (equipment.serviceFrequencyEvery || 'Month') : null;
                const calculatedNextServiceDate = finalNeedsService
                    ? computeNextServiceDate(lastServiceDate, serviceFrequency, serviceFrequencyEvery)
                    : null;

                if (finalNeedsService && !lastServiceDate) {
                    toast.error(`Add a last service date for ${equipment.name}.`, { id: toastId });
                    return;
                }
                if (finalNeedsService && !calculatedNextServiceDate) {
                    toast.error(`Add a valid service frequency for ${equipment.name}.`, { id: toastId });
                    return;
                }

                equipmentPayloads.push({
                    id: equipmentId,
                    name: equipment.name,
                    type: equipment.type,
                    typeId: equipment.typeId,
                    make: equipment.make || '',
                    makeId: equipment.makeId || '',
                    model: equipment.model || '',
                    modelId: equipment.modelId || equipment.universalEquipmentId || '',
                    universalEquipmentId: equipment.universalEquipmentId || equipment.modelId || '',
                    manualPdfLink: equipment.manualPdfLink || '',
                    notes: '',
                    customerId: selectedCustomerId,
                    customerName,
                    serviceLocationId: selectedLocationId,
                    bodyOfWaterId,
                    dateInstalled: new Date(),
                    active: true,
                    isActive: true,
                    needsService: finalNeedsService,
                    lastServiceDate,
                    nextServiceDate: calculatedNextServiceDate,
                    serviceFrequency,
                    serviceFrequencyEvery,
                    cleanFilterPressure: null,
                    currentPressure: null,
                    status: 'Operational',
                    verified: false,
                });
            }

            const saved = await runTransaction(db, async (transaction) => {
                const locationData = (await transaction.get(serviceLocationRef)).data();
                if (locationData?.customerId !== selectedCustomerId) return false;

                const existingBodyIds = locationData.bodiesOfWaterId;
                transaction.update(serviceLocationRef, {
                    bodiesOfWaterId: typeof existingBodyIds === 'string' && existingBodyIds
                        ? [existingBodyIds, bodyOfWaterId]
                        : arrayUnion(bodyOfWaterId),
                });
                transaction.set(doc(db, 'companies', recentlySelectedCompany, 'bodiesOfWater', bodyOfWaterId), bodyOfWater);
                for (const equipment of equipmentPayloads) {
                    transaction.set(doc(db, 'companies', recentlySelectedCompany, 'equipment', equipment.id), equipment);
                }
                return true;
            });
            if (!saved) {
                toast.error('This service location is no longer available for this customer.', { id: toastId });
                return;
            }

            await Promise.all(equipmentPayloads.map(async (equipment) => {
                try {
                    await queueUniversalEquipmentSuggestion({
                        db,
                        companyId: recentlySelectedCompany,
                        companyName: recentlySelectedCompanyName || '',
                        user,
                        equipment,
                        source: 'bodyOfWaterCreateEquipment',
                    });
                } catch (suggestionError) {
                    console.error('Error creating universal equipment suggestion:', suggestionError);
                }
            }));

            toast.success('Body of water created.', { id: toastId });
            navigate(`/company/bodiesOfWater/detail/${bodyOfWaterId}`);
        } catch (error) {
            console.error('Error creating body of water: ', error);
            toast.error(userFacingErrorMessage(error, 'Failed to create body of water.'), { id: toastId });
        } finally {
            setLoading(false);
        }
    };

    const updateDefaultEquipmentCatalog = (index, nextEquipment) => {
        setDefaultEquipment((currentEquipment) => currentEquipment.map((equipment, currentIndex) => (
            currentIndex === index
                ? (() => {
                    const merged = { ...equipment, ...nextEquipment };
                    const shouldDefaultNeedsService = equipmentDefaultsToNeedsService(merged);
                    return {
                        ...merged,
                        name: equipment.name?.trim() ? equipment.name : buildEquipmentNickname(merged),
                        needsService: shouldDefaultNeedsService ? true : merged.needsService,
                        serviceFrequency: shouldDefaultNeedsService && !merged.serviceFrequency ? 6 : merged.serviceFrequency,
                        serviceFrequencyEvery: shouldDefaultNeedsService && !merged.serviceFrequencyEvery ? 'Month' : merged.serviceFrequencyEvery,
                    };
                })()
                : equipment
        )));
    };

    const updateDefaultEquipmentField = (index, field, value) => {
        setDefaultEquipment((currentEquipment) => currentEquipment.map((equipment, currentIndex) => (
            currentIndex === index ? { ...equipment, [field]: value } : equipment
        )));
    };

    return (
        <div className="min-h-screen bg-slate-50 p-4 sm:p-6 lg:p-8">
            <div className="w-full space-y-6">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                        <Link
                            to={selectedCustomerId ? `/company/customers/details/${selectedCustomerId}/locations` : '/company/bodiesOfWater'}
                            className="app-back-link"
                        >
                            &larr; Back
                        </Link>
                        <h1 className="mt-2 text-3xl font-bold text-slate-950">Create Body of Water</h1>
                        <p className="mt-1 text-sm text-slate-500">
                            Add a body of water to a service location and seed the standard equipment.
                        </p>
                    </div>

                    <Link
                        to={selectedCustomerId ? `/company/customers/details/${selectedCustomerId}/locations` : '/company/bodiesOfWater'}
                        className="rounded-lg bg-white px-4 py-2 text-sm font-semibold text-slate-700 shadow-sm ring-1 ring-slate-200 hover:bg-slate-50"
                    >
                        Cancel
                    </Link>
                </div>

                <form onSubmit={handleCreate} className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
                    <div className="space-y-6">
                        <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                            <div className="mb-4">
                                <h2 className="text-lg font-bold text-slate-950">Owner Details</h2>
                            </div>

                            <div className="grid gap-4 md:grid-cols-2">
                                {!customerIdParam && (
                                    <Field label="Customer">
                                        <select
                                            value={selectedCustomerId}
                                            onChange={(event) => {
                                                setSelectedCustomerId(event.target.value);
                                                setSelectedLocationId('');
                                            }}
                                            className={inputClass}
                                        >
                                            <option value="">Select customer...</option>
                                            {customers.map((customer) => (
                                                <option key={customer.id} value={customer.id}>
                                                    {customer.displayAsCompany
                                                        ? customer.companyName
                                                        : `${customer.firstName || ''} ${customer.lastName || ''}`.trim()}
                                                </option>
                                            ))}
                                        </select>
                                    </Field>
                                )}

                                {!serviceLocationIdParam && (
                                    <Field label="Service Location">
                                        <select
                                            value={selectedLocationId}
                                            onChange={(event) => setSelectedLocationId(event.target.value)}
                                            className={inputClass}
                                            disabled={!selectedCustomerId || contextLoading}
                                        >
                                            <option value="">Select service location...</option>
                                            {locations.map((location) => (
                                                <option key={location.id} value={location.id}>
                                                    {location.nickName || location.address?.streetAddress || 'Service Location'}
                                                </option>
                                            ))}
                                        </select>
                                    </Field>
                                )}

                                <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Customer</p>
                                    <p className="mt-1 text-sm font-semibold text-slate-900">{customerName}</p>
                                </div>

                                <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Service Location</p>
                                    <p className="mt-1 text-sm font-semibold text-slate-900">
                                        {selectedLocation?.nickName || selectedLocation?.address?.streetAddress || 'Select a location'}
                                    </p>
                                </div>
                            </div>
                        </section>

                        <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                            <div className="mb-4">
                                <h2 className="text-lg font-bold text-slate-950">Body of Water Details</h2>
                            </div>

                            <div className="grid gap-4 md:grid-cols-2">
                                <Field label="Name">
                                    <input value={name} onChange={(event) => setName(event.target.value)} className={inputClass} required />
                                </Field>

                                <Field label="Gallons">
                                    <input value={gallons} onChange={(event) => setGallons(event.target.value)} className={inputClass} inputMode="numeric" />
                                </Field>

	                                <Field label="Water Type">
	                                    <select value={waterType} onChange={(event) => setWaterType(event.target.value)} className={inputClass}>
	                                        {WATER_TYPE_OPTIONS.map((option) => (
	                                            <option key={option} value={option}>{option}</option>
	                                        ))}
	                                    </select>
	                                </Field>

                                <Field label="Material">
                                    <input value={material} onChange={(event) => setMaterial(event.target.value)} className={inputClass} />
                                </Field>

                                <Field label="Shape">
                                    <select value={shape} onChange={(event) => setShape(event.target.value)} className={inputClass}>
                                        <option value="">Not specified</option>
                                        <option value="Rectangle">Rectangle</option>
                                        <option value="Square">Square</option>
                                        <option value="Kidney">Kidney</option>
                                        <option value="Circular">Circular</option>
                                    </select>
                                </Field>

                                <Field label="Last Filled">
                                    <input type="date" value={lastFilled} onChange={(event) => setLastFilled(event.target.value)} className={inputClass} />
                                </Field>

                                <div className="md:col-span-2">
                                    <Field label="Notes">
                                        <textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={4} className={inputClass} />
                                    </Field>
                                </div>
                            </div>
                        </section>
                    </div>

                    <aside className="space-y-6">
                        {canCreateEquipment && <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                            <label className="flex items-center justify-between gap-3 text-lg font-bold text-slate-950">
                                Add default equipment
                                <input
                                    type="checkbox"
                                    checked={includeDefaultEquipment}
                                    onChange={(event) => setCreateDefaultEquipment(event.target.checked)}
                                    className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                                />
                            </label>

                            {includeDefaultEquipment && <div className="mt-4 space-y-3">
                                {defaultEquipment.map((equipment, index) => (
                                    <div key={`${equipment.type}-${index}`} className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                                        <div className="flex items-start justify-between gap-3">
                                            <div>
                                                <p className="font-semibold text-slate-900">{equipment.name}</p>
                                                <p className="text-sm text-slate-500">{equipment.type}</p>
                                            </div>
                                            <span className="rounded-full border border-emerald-100 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">
                                                Operational
                                            </span>
                                        </div>
                                        <div className="mt-3">
                                            <EquipmentCatalogPicker
                                                value={equipment}
                                                onChange={(nextEquipment) => updateDefaultEquipmentCatalog(index, nextEquipment)}
                                                inputClassName={inputClass}
                                                labelClassName="block text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1"
                                                gridClassName="grid gap-3"
                                            />
                                        </div>
	                                        {equipment.needsService && (
	                                            <div className="mt-3 grid gap-3">
	                                                <Field label="Last Service Date">
	                                                    <input
	                                                        type="date"
	                                                        value={equipment.lastServiceDate || ''}
	                                                        onChange={(event) => updateDefaultEquipmentField(index, 'lastServiceDate', event.target.value)}
	                                                        required
	                                                        className={inputClass}
	                                                    />
	                                                </Field>
	                                                <Field label="Next Service Date">
	                                                    <input
	                                                        type="date"
	                                                        value={getEquipmentNextServiceDateInput(equipment)}
	                                                        readOnly
	                                                        className={`${inputClass} bg-slate-50`}
	                                                    />
	                                                </Field>
	                                                <div className="grid gap-3 sm:grid-cols-[100px_minmax(0,1fr)]">
	                                                    <Field label="Frequency">
	                                                        <input
	                                                            type="number"
	                                                            min="1"
	                                                            value={equipment.serviceFrequency || ''}
	                                                            onChange={(event) => updateDefaultEquipmentField(index, 'serviceFrequency', event.target.value)}
	                                                            required
	                                                            className={inputClass}
	                                                        />
	                                                    </Field>
	                                                    <Field label="Unit">
	                                                        <select
	                                                            value={equipment.serviceFrequencyEvery || 'Month'}
	                                                            onChange={(event) => updateDefaultEquipmentField(index, 'serviceFrequencyEvery', event.target.value)}
	                                                            required
	                                                            className={inputClass}
	                                                        >
	                                                            <option value="Day">Day</option>
	                                                            <option value="Week">Week</option>
	                                                            <option value="Month">Month</option>
	                                                            <option value="Year">Year</option>
	                                                        </select>
	                                                    </Field>
	                                                </div>
	                                            </div>
	                                        )}
                                    </div>
                                ))}
                            </div>}
                        </section>}

                        <button
                            type="submit"
                            disabled={loading || contextLoading}
                            className="w-full rounded-lg bg-blue-600 px-5 py-3 text-sm font-bold text-white shadow-sm hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                            {loading ? 'Creating...' : 'Create Body of Water'}
                        </button>
                    </aside>
                </form>
            </div>
        </div>
    );
};

export default CreateBodyOfWater;
