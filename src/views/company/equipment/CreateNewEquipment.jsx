import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import { CHEMICAL_DISPENSERS_FEATURE_FLAG_ID } from '../../../utils/models/FeatureFlag';
import { workspaceSelectStyles } from '../../../components/workspace/workspaceStyles';
import WorkspaceRecordHeader from '../../../components/workspace/WorkspaceRecordHeader';

import React, { useState, useContext, useEffect } from 'react';
import { useNavigate, useParams, Link, useLocation } from 'react-router-dom';
import { db } from '../../../utils/config';
import { collection, doc, getDoc, query, where, getDocs, orderBy, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import { Context } from '../../../context/AuthContext';
import { Customer } from '../../../utils/models/Customer';
import {
    EQUIPMENT_STATUS,
    buildEquipmentNickname,
    equipmentDefaultsToNeedsService,
    isFilterEquipment,
} from '../../../utils/models/Equipment';
import Select from 'react-select';
import { v4 as uuidv4 } from 'uuid';
import useCompanyPermissions from '../../../hooks/useCompanyPermissions';
import { appAlert } from '../../../utils/appDialog';
import { queueUniversalEquipmentSuggestion } from '../../../utils/universalEquipmentSuggestions';

const getDateFromReplacementContext = (value) => {
    if (!value) return new Date();
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
};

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

const CUSTOM_CATEGORY_OPTION = { value: 'Other', label: 'Custom Category' };
const CHEMICAL_DISPENSER_OPTION = { value: 'Chemical Dispenser', label: 'Chemical Dispenser' };
const CUSTOM_MAKE_OPTION = { value: 'Other', label: 'Custom Make' };
const CUSTOM_MODEL_OPTION = { value: 'Other', label: 'Custom Equipment' };

const CreateNewEquipment = () => {
    const navigate = useNavigate();
    const location = useLocation();
    const { recentlySelectedCompany, recentlySelectedCompanyName, user, isFeatureEnabled } = useContext(Context);
    const chemicalDispensersEnabled = isFeatureEnabled?.(CHEMICAL_DISPENSERS_FEATURE_FLAG_ID);
    const { requirePermission } = useCompanyPermissions();
    const { customerId: customerIdParam, locationId: locationIdParam, bodyOfWaterId: bodyOfWaterIdParam } = useParams();
    const replacementContext = location.state?.replacementContext || null;
    const isReplacementFlow = Boolean(replacementContext?.replacesEquipmentId);
    const customerIdToLoad = customerIdParam || replacementContext?.customerId || '';
    const locationIdToLoad = locationIdParam || replacementContext?.serviceLocationId || '';
    const bodyOfWaterIdToLoad = bodyOfWaterIdParam || replacementContext?.bodyOfWaterId || '';

    // Form State
    const [name, setName] = useState('');
    const [category, setCategory] = useState(CUSTOM_CATEGORY_OPTION);
    const [customCategory, setCustomCategory] = useState('');
    const [make, setMake] = useState(CUSTOM_MAKE_OPTION);
    const [customMake, setCustomMake] = useState('');
    const [model, setModel] = useState(CUSTOM_MODEL_OPTION);
    const [customModel, setCustomModel] = useState('');
    const [dateInstalled, setDateInstalled] = useState('');
    const [cleanFilterPressure, setCleanFilterPressure] = useState('');
    const [needsService, setNeedsService] = useState(false);
    const [lastServiceDate, setLastServiceDate] = useState('');
    const [serviceFrequency, setServiceFrequency] = useState('Month');
    const [serviceFrequencyEvery, setServiceFrequencyEvery] = useState(6);
    const [notes, setNotes] = useState('');

    // Relational Data State
    const [selectedCustomer, setSelectedCustomer] = useState(null);
    const [selectedLocation, setSelectedLocation] = useState(null);
    const [selectedBodyOfWater, setSelectedBodyOfWater] = useState(null);

    // Lists for Selects
    const [customers, setCustomers] = useState([]);
    const [serviceLocations, setServiceLocations] = useState([]);
    const [bodiesOfWater, setBodiesOfWater] = useState([]);
    const [equipmentTypes, setEquipmentTypes] = useState([]);
    const [equipmentMakes, setEquipmentMakes] = useState([]);
    const [equipmentModels, setEquipmentModels] = useState([]);
    const [selectedCatalogManualLink, setSelectedCatalogManualLink] = useState('');

    const selectedEquipmentDraft = {
        name,
        type: customCategory || category?.label || category?.value || '',
        make: customMake || make?.label || make?.value || '',
        model: customModel || model?.model || model?.name || model?.label || '',
    };
    const selectedEquipmentIsFilter = isFilterEquipment(selectedEquipmentDraft);
    const nextServiceDatePreview = needsService
        ? formatDateInput(computeNextServiceDate(
            dateInputToLocalDate(lastServiceDate),
            serviceFrequencyEvery,
            serviceFrequency
        ))
        : '';

    // Fetch initial data for selects
    useEffect(() => {
        const fetchData = async () => {
            if (recentlySelectedCompany) {
                // Fetch customers if no specific customer is passed in params
                if (!customerIdToLoad) {
                    const custQuery = query(collection(db, 'companies', recentlySelectedCompany, 'customers'), orderBy("firstName"), where('active', '==', true));
                    const custSnapshot = await getDocs(custQuery);
                    const customerData = custSnapshot.docs.map(doc => ({ ...Customer.fromFirestore(doc), value: doc.id, label: `${doc.data().firstName} ${doc.data().lastName}` }));
                    setCustomers(customerData);
                }
                // Fetch all universal equipment types
                const typesQuery = query(collection(db, 'universal', 'equipment', 'equipmentTypes'));
                const typesSnapshot = await getDocs(typesQuery);
                setEquipmentTypes(typesSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data(), value: doc.data().name, label: doc.data().name })));
            }
        };
        fetchData();
    }, [recentlySelectedCompany, customerIdToLoad]);

    // Handle param-based data loading
    useEffect(() => {
        const loadParamData = async () => {
            if (customerIdToLoad && recentlySelectedCompany) {
                const custRef = doc(db, 'companies', recentlySelectedCompany, 'customers', customerIdToLoad);
                const custSnap = await getDoc(custRef);
                if (custSnap.exists()) setSelectedCustomer({ ...custSnap.data(), value: custSnap.id, label: `${custSnap.data().firstName} ${custSnap.data().lastName}` });
            }
            if (locationIdToLoad && recentlySelectedCompany) {
                const locRef = doc(db, 'companies', recentlySelectedCompany, 'serviceLocations', locationIdToLoad);
                const locSnap = await getDoc(locRef);
                if (locSnap.exists()) {
                    setSelectedLocation({ ...locSnap.data(), value: locSnap.id, label: locSnap.data().address.streetAddress });
                }
            }
            if (bodyOfWaterIdToLoad && recentlySelectedCompany) {
                const bowRef = doc(db, 'companies', recentlySelectedCompany, 'bodiesOfWater', bodyOfWaterIdToLoad);
                const bowSnap = await getDoc(bowRef);
                if (bowSnap.exists()) setSelectedBodyOfWater({ ...bowSnap.data(), value: bowSnap.id, label: bowSnap.data().name });
            }
        };
        loadParamData();
    }, [customerIdToLoad, locationIdToLoad, bodyOfWaterIdToLoad, recentlySelectedCompany]);


    // Dependent dropdown logic
    useEffect(() => {
        if (selectedCustomer && recentlySelectedCompany && !locationIdToLoad) {
            const fetchLocations = async () => {
                const locQuery = query(collection(db, 'companies', recentlySelectedCompany, 'serviceLocations'), where('customerId', '==', selectedCustomer.value));
                const locSnapshot = await getDocs(locQuery);
                let list = locSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data(), value: doc.id, label: doc.data().address.streetAddress }))
                setServiceLocations(list);
                if (list.length > 0) setSelectedLocation(list[0])
            };
            fetchLocations();
        }
    }, [selectedCustomer, recentlySelectedCompany, locationIdToLoad]);

    useEffect(() => {
        if (selectedLocation && recentlySelectedCompany && !bodyOfWaterIdToLoad) {
            const fetchBOWs = async () => {
                const bowQuery = query(collection(db, 'companies', recentlySelectedCompany, 'bodiesOfWater'), where('serviceLocationId', '==', selectedLocation.value));
                const bowSnapshot = await getDocs(bowQuery);
                let list = bowSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data(), value: doc.id, label: doc.data().name }))
                setBodiesOfWater(list);
                if (list.length > 0) setSelectedBodyOfWater(list[0])

            };
            fetchBOWs();
        }
    }, [selectedLocation, recentlySelectedCompany, bodyOfWaterIdToLoad]);

    useEffect(() => {
        if (category?.id && category.value !== 'Other') {
            const fetchMakes = async () => {
                const q = query(collection(db, 'universal', 'equipment', 'equipmentMakes'), where('types', 'array-contains', category.id));
                const snapshot = await getDocs(q);
                setEquipmentMakes(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data(), value: doc.data().name, label: doc.data().name })));
            };
            fetchMakes();
        } else if (category?.value === 'Other' || category?.value === CHEMICAL_DISPENSER_OPTION.value) {
            setEquipmentMakes([]);
            setMake((current) => current?.value === 'Other' ? current : CUSTOM_MAKE_OPTION);
            setModel((current) => current?.value === 'Other' ? current : CUSTOM_MODEL_OPTION);
        } else {
            setEquipmentMakes([]);
            setMake(null);
            setModel(null);
        }
    }, [category]);

    useEffect(() => {
        if (category?.id && make && category.value !== 'Other' && make.value !== 'Other') {
            const fetchModels = async () => {
                const q = query(collection(db, 'universal', 'equipment', 'equipment'), where('typeId', '==', category.id), where('makeId', '==', make.id));
                const snapshot = await getDocs(q);
                setEquipmentModels(snapshot.docs.map(doc => ({
                    id: doc.id,
                    ...doc.data(),
                    value: doc.id,
                    label: doc.data().model || doc.data().name || 'Equipment Model',
                })));
            };
            fetchModels();
        } else if (make?.value === 'Other') {
            setEquipmentModels([]);
            setModel((current) => current?.value === 'Other' ? current : CUSTOM_MODEL_OPTION);
            setSelectedCatalogManualLink('');
        } else {
            setEquipmentModels([]);
            setModel(null);
            setSelectedCatalogManualLink('');
        }
    }, [category, make]);

    const handleCategoryChange = (selected) => {
        const isCustomCategory = selected?.value === 'Other' || selected?.value === CHEMICAL_DISPENSER_OPTION.value;
        setCategory(selected);
        setMake(isCustomCategory ? CUSTOM_MAKE_OPTION : null);
        setModel(isCustomCategory ? CUSTOM_MODEL_OPTION : null);
        setCustomCategory('');
        setCustomMake('');
        setCustomModel('');
        setSelectedCatalogManualLink('');
        if (!name.trim()) {
            setName(buildEquipmentNickname({ type: selected?.label || selected?.value || '' }));
        }
        if (equipmentDefaultsToNeedsService({ type: selected?.label || selected?.value || '' })) {
            setNeedsService(true);
        }
    };

    const handleNameChange = (value) => {
        setName(value);
        if (equipmentDefaultsToNeedsService({ ...selectedEquipmentDraft, name: value })) {
            setNeedsService(true);
        }
    };

    const handleNeedsServiceChange = (value) => {
        setNeedsService(value || equipmentDefaultsToNeedsService(selectedEquipmentDraft));
    };

    const handleMakeChange = (selected) => {
        const isCustomMake = selected?.value === 'Other';
        setMake(selected);
        setModel(isCustomMake ? CUSTOM_MODEL_OPTION : null);
        setCustomMake('');
        setCustomModel('');
        setSelectedCatalogManualLink('');
        if (!name.trim()) {
            setName(buildEquipmentNickname({
                type: category?.label || customCategory,
                make: selected?.label || selected?.value || '',
            }));
        }
        if (equipmentDefaultsToNeedsService({
            type: category?.label || customCategory,
            make: selected?.label || selected?.value || '',
        })) {
            setNeedsService(true);
        }
    };

    const handleModelChange = (selected) => {
        setModel(selected);
        setCustomModel('');
        setSelectedCatalogManualLink(selected?.manualPdfLink || '');

        if (selected && selected.value !== 'Other') {
            const nickname = buildEquipmentNickname({
                type: category?.label || customCategory,
                make: make?.label || customMake,
                model: selected.model || selected.name || selected.label || '',
            });
            if (!name.trim()) setName(nickname || selected.name || selected.model || selected.label || '');
            if (equipmentDefaultsToNeedsService({
                type: category?.label || customCategory,
                make: make?.label || customMake,
                model: selected.model || selected.name || selected.label || '',
            })) {
                setNeedsService(true);
            }
            if (!selectedCatalogManualLink && selected.manualPdfLink) {
                setSelectedCatalogManualLink(selected.manualPdfLink);
            }
        }
    };

    const handleCustomCategoryChange = (value) => {
        setCustomCategory(value);
        if (equipmentDefaultsToNeedsService({ type: value, name })) setNeedsService(true);
        if (!name.trim()) setName(buildEquipmentNickname({ type: value }));
    };

    const handleCustomMakeChange = (value) => {
        setCustomMake(value);
        if (equipmentDefaultsToNeedsService({ type: customCategory || category?.label, make: value, name })) {
            setNeedsService(true);
        }
    };

    const handleCustomModelChange = (value) => {
        setCustomModel(value);
        const draft = {
            type: customCategory || category?.label,
            make: customMake || make?.label,
            model: value,
        };
        if (equipmentDefaultsToNeedsService(draft)) setNeedsService(true);
        if (!name.trim()) setName(buildEquipmentNickname(draft));
    };

    const copyCatalogPartsToEquipment = async (equipmentId, catalogEquipmentId) => {
        if (!catalogEquipmentId || !recentlySelectedCompany) return;

        const partsSnapshot = await getDocs(
            collection(db, 'universal', 'equipment', 'equipment', catalogEquipmentId, 'parts')
        );

        const writes = partsSnapshot.docs.map((partDoc) => {
            const part = partDoc.data();
            const partId = 'com_equ_par_' + uuidv4();

            return setDoc(
                doc(db, 'companies', recentlySelectedCompany, 'equipment', equipmentId, 'parts', partId),
                {
                    id: partId,
                    name: part.name || '',
                    sku: part.sku || '',
                    make: part.make || ((make && make.value === 'Other') ? customMake : (make && make.label) || ''),
                    model: part.model || ((model && model.value === 'Other') ? customModel : (model && model.label) || ''),
                    manualPdfLink: part.manualPdfLink || '',
                    universalPartId: part.id || partDoc.id,
                    universalEquipmentId: catalogEquipmentId,
                    createdAt: new Date(),
                }
            );
        });

        await Promise.all(writes);
    };

    const handleCreate = async (e) => {
        e.preventDefault();
        if (!requirePermission("62", "create equipment")) return;

        if (!recentlySelectedCompany || !selectedCustomer) {
            await appAlert('A customer must be selected.');
            return;
        }

        try {
            const equipmentId = "com_equ_" + uuidv4()
            const isCustomType = category?.value === 'Other';
            const isCustomMake = make?.value === 'Other';
            const isCustomModel = model?.value === 'Other';
            const catalogEquipmentId = !isCustomModel ? (model?.id || '') : '';

            const finalType = isCustomType ? customCategory : (category && category.label) || '';
            const finalMake = isCustomMake ? customMake : (make && make.label) || '';
            const finalModel = isCustomModel ? customModel : (model && model.label) || '';
            const finalIsFilter = isFilterEquipment({
                name,
                type: finalType,
                make: finalMake,
                model: finalModel,
            });
            const numericCleanFilterPressure = Number(cleanFilterPressure);
            const createdAt = new Date();
            const finalDateInstalled = dateInstalled ? new Date(dateInstalled) : null;
            const finalNeedsService = needsService || equipmentDefaultsToNeedsService({
                name,
                type: finalType,
                make: finalMake,
                model: finalModel,
            });
            const numericServiceFrequency = Number(serviceFrequencyEvery);
            const finalLastServiceDate = finalNeedsService ? dateInputToLocalDate(lastServiceDate) : null;
            const finalNextServiceDate = finalNeedsService
                ? computeNextServiceDate(finalLastServiceDate, numericServiceFrequency, serviceFrequency)
                : null;

            if (finalNeedsService && !finalLastServiceDate) {
                await appAlert('Add a last service date before saving equipment that needs service.');
                return;
            }

            if (finalNeedsService && (!Number.isFinite(numericServiceFrequency) || numericServiceFrequency <= 0 || !serviceFrequency || !finalNextServiceDate)) {
                await appAlert('Add a valid service frequency so the next service date can be calculated.');
                return;
            }

            const newEquipment = {
                id: equipmentId,
                name,
                type: finalType,
                typeId: isCustomType ? '' : (category && category.id) || '',
                make: finalMake,
                makeId: isCustomMake ? '' : (make && make.id) || '',
                model: finalModel,
                modelId: catalogEquipmentId,
                universalEquipmentId: catalogEquipmentId,
                manualPdfLink: isCustomModel ? '' : (model?.manualPdfLink || ''),
                createdAt,
                createdAtMillis: createdAt.getTime(),
                dateInstalled: finalDateInstalled,
                cleanFilterPressure: finalIsFilter && cleanFilterPressure !== '' && Number.isFinite(numericCleanFilterPressure)
                    ? numericCleanFilterPressure
                    : null,
                serviceFrequency: finalNeedsService ? numericServiceFrequency : null,
                serviceFrequencyEvery: finalNeedsService ? serviceFrequency : null,
                notes,
                customerId: selectedCustomer?.value || '',
                customerName: selectedCustomer?.label || '',
                serviceLocationId: selectedLocation?.value || '',
                bodyOfWaterId: selectedBodyOfWater?.value || '',
                lastServiceDate: finalLastServiceDate,
                nextServiceDate: finalNextServiceDate,
                isActive: true,
                active: true,
                dateUninstalled: null,
                needsService: finalNeedsService,
                status: EQUIPMENT_STATUS.OPERATIONAL,
                currentPressure: null,
                ...(isReplacementFlow ? {
                    replacesEquipmentId: replacementContext.replacesEquipmentId,
                    replacedEquipmentName: replacementContext.replacedEquipmentName || '',
                } : {})
            };
            const batch = writeBatch(db);
            batch.set(doc(db, 'companies', recentlySelectedCompany, 'equipment', equipmentId), newEquipment);
            await queueUniversalEquipmentSuggestion({
                db,
                batch,
                companyId: recentlySelectedCompany,
                companyName: recentlySelectedCompanyName || '',
                user,
                equipment: newEquipment,
                flags: { isCustomType, isCustomMake, isCustomModel },
                source: 'companyEquipmentCreate',
            });
            await batch.commit();
            await copyCatalogPartsToEquipment(equipmentId, catalogEquipmentId);
            if (isReplacementFlow) {
                await updateDoc(
                    doc(db, 'companies', recentlySelectedCompany, 'equipment', replacementContext.replacesEquipmentId),
                    {
                        isActive: false,
                        active: false,
                        dateUninstalled: getDateFromReplacementContext(replacementContext.dateUninstalled),
                        needsService: false,
                        nextServiceDate: null,
                        status: EQUIPMENT_STATUS.UNINSTALLED,
                        replacedByEquipmentId: equipmentId,
                        replacementJobId: '',
                        replacementTaskId: '',
                    }
                );
            }
            navigate(`/company/equipment/detail/${equipmentId}`);
        } catch (error) {
            console.error("Error creating new equipment: ", error);
            appAlert(userFacingErrorMessage(error, "Failed to create equipment. Please check the console for details."));
        }
    };

    const selectStyles = workspaceSelectStyles({
        control: (provided) => ({ ...provided, backgroundColor: 'white', border: '1px solid #d1d5db', borderRadius: '0.5rem', padding: '0.3rem' }),
        menu: (provided) => ({ ...provided, zIndex: 20 }),
    });

    return (
        <div className="min-h-screen bg-gray-50 p-4 sm:p-6 lg:p-8">
            <div className="max-w-screen-xl mx-auto">
                <WorkspaceRecordHeader title={<>{isReplacementFlow ? 'Create Replacement Equipment' : 'Create New Equipment'}</>} eyebrow="Company operations"><div className="flex justify-between items-center mb-6">

                    <Link to={isReplacementFlow ? `/company/equipment/detail/${replacementContext.replacesEquipmentId}` : '/company/equipment'} className='py-2 px-4 bg-gray-200 text-gray-800 font-semibold rounded-lg hover:bg-gray-300 transition'>
                        Cancel
                    </Link>
                </div></WorkspaceRecordHeader>

                <form onSubmit={handleCreate} className="bg-white shadow-lg rounded-xl p-6 space-y-6">
                    {isReplacementFlow && (
                        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                            This equipment will replace {replacementContext.replacedEquipmentName || 'the selected equipment'}.
                        </div>
                    )}
                    {/* Section 1: Customer and Location */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-6 border-b pb-6">
                        <h3 className="text-lg font-semibold text-gray-700 md:col-span-3">Owner Details</h3>
                        <Select
                            value={selectedCustomer}
                            options={customers}
                            onChange={setSelectedCustomer}
                            placeholder="Select a Customer..."
                            styles={selectStyles}
                            isDisabled={!!customerIdToLoad}
                        />
                        <Select
                            value={selectedLocation}
                            options={serviceLocations}
                            onChange={setSelectedLocation}
                            placeholder="Select a Service Location..."
                            styles={selectStyles}
                            isDisabled={!selectedCustomer || !!locationIdToLoad}
                        />
                        <Select
                            value={selectedBodyOfWater}
                            options={bodiesOfWater}
                            onChange={setSelectedBodyOfWater}
                            placeholder="Select a Body of Water..."
                            styles={selectStyles}
                            isDisabled={!selectedLocation || !!bodyOfWaterIdToLoad}
                        />
                    </div>

                    {/* Section 2: Equipment Details */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-6 border-b pb-6">
                        <h3 className="text-lg font-semibold text-gray-700 md:col-span-3">Equipment Specifications</h3>
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">Category</label>
                            <Select options={[CUSTOM_CATEGORY_OPTION, ...equipmentTypes, ...(chemicalDispensersEnabled && !equipmentTypes.some(type => type.value === CHEMICAL_DISPENSER_OPTION.value) ? [CHEMICAL_DISPENSER_OPTION] : [])]} value={category} onChange={handleCategoryChange} styles={selectStyles} placeholder="Select Category..." />
	                            {category?.value === 'Other' && <input type="text" value={customCategory} onChange={e => handleCustomCategoryChange(e.target.value)} className="mt-2 w-full p-2 border border-gray-300 rounded-lg" placeholder="Custom Category Name" />}
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">Make</label>
                            <Select options={[CUSTOM_MAKE_OPTION, ...equipmentMakes]} value={make} onChange={handleMakeChange} styles={selectStyles} placeholder="Select Make..." isDisabled={!category} />
	                            {make?.value === 'Other' && <input type="text" value={customMake} onChange={e => handleCustomMakeChange(e.target.value)} className="mt-2 w-full p-2 border border-gray-300 rounded-lg" placeholder="Custom Make Name" />}
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">Model</label>
                            <Select options={[CUSTOM_MODEL_OPTION, ...equipmentModels]} value={model} onChange={handleModelChange} styles={selectStyles} placeholder="Select Model..." isDisabled={!make} />
	                            {model?.value === 'Other' && <input type="text" value={customModel} onChange={e => handleCustomModelChange(e.target.value)} className="mt-2 w-full p-2 border border-gray-300 rounded-lg" placeholder="Custom Model Name" />}
                            {selectedCatalogManualLink && (
                                <a
                                    href={selectedCatalogManualLink}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="mt-2 inline-block text-sm font-semibold text-blue-600 hover:text-blue-800"
                                >
                                    View catalog manual
                                </a>
                            )}
                        </div>
                    </div>

                    {/* Section 3: Additional Info */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                        <h3 className="text-lg font-semibold text-gray-700 md:col-span-3">Service & Installation</h3>
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">Equipment Nickname</label>
                            <input type="text" value={name} onChange={e => handleNameChange(e.target.value)} className="w-full p-2 border border-gray-300 rounded-lg" placeholder="e.g., Main Pool Pump" required />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">Date Installed</label>
                            <input type="date" value={dateInstalled} onChange={e => setDateInstalled(e.target.value)} className="w-full p-2 border border-gray-300 rounded-lg" />
                        </div>
                        {selectedEquipmentIsFilter && (
                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">Clean Filter Pressure (PSI)</label>
                                <input type="text" value={cleanFilterPressure} onChange={e => setCleanFilterPressure(e.target.value)} className="w-full p-2 border border-gray-300 rounded-lg" placeholder="e.g., 25" />
                            </div>
                        )}
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">Will This Equipment Need Service?</label>
                            <select
	                                value={needsService ? 'yes' : 'no'}
	                                onChange={e => handleNeedsServiceChange(e.target.value === 'yes')}
	                                className="w-full p-2 border border-gray-300 rounded-lg bg-white"
	                            >
                                <option value="no">No</option>
                                <option value="yes">Yes</option>
                            </select>
                        </div>
                        {needsService && (
                            <>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Last Service Date</label>
                                    <input
                                        type="date"
                                        value={lastServiceDate}
                                        onChange={e => setLastServiceDate(e.target.value)}
                                        className="w-full p-2 border border-gray-300 rounded-lg"
                                        required
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Next Service Date</label>
                                    <input
                                        type="date"
                                        value={nextServiceDatePreview}
                                        readOnly
                                        className="w-full p-2 border border-gray-300 rounded-lg bg-gray-50"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Service Frequency</label>
                                    <div className='flex gap-4'>
                                        <input type="number" min="1" value={serviceFrequencyEvery} onChange={e => setServiceFrequencyEvery(e.target.value)} className="w-1/3 p-2 border border-gray-300 rounded-lg" required />
                                        <select value={serviceFrequency} onChange={e => setServiceFrequency(e.target.value)} className="w-2/3 p-2 border border-gray-300 rounded-lg bg-white" required>
                                            <option value="Day">Days</option>
                                            <option value="Week">Weeks</option>
                                            <option value="Month">Months</option>
                                            <option value="Year">Years</option>
                                        </select>
                                    </div>
                                </div>
                            </>
                        )}
                        <div className='md:col-span-3'>
                            <label className="block text-sm font-medium text-gray-700 mb-1">Notes</label>
                            <textarea value={notes} onChange={e => setNotes(e.target.value)} className="w-full p-2 border border-gray-300 rounded-lg" rows="4" placeholder="Add any relevant notes here..."></textarea>
                        </div>
                    </div>

                    <div className="flex justify-end pt-4">
                        <button type="submit" className="py-2 px-6 bg-blue-600 text-white font-bold rounded-lg shadow-md hover:bg-blue-700 transition">
                            {isReplacementFlow ? 'Create Replacement Equipment' : 'Create Equipment'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

export default CreateNewEquipment;
