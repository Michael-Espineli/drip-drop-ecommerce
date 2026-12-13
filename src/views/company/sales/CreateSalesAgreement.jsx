import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import Select from 'react-select';
import { collection, doc, getDoc, onSnapshot, serverTimestamp, updateDoc } from 'firebase/firestore';
import toast from 'react-hot-toast';
import {
  FaFileSignature,
  FaPlus,
  FaSave,
} from 'react-icons/fa';
import { Context } from '../../../context/AuthContext';
import { db } from '../../../utils/config';
import {
  SalesAgreement,
  SalesAgreementChemicalBillingMode,
  SalesAgreementPnlChemicalCostMode,
  SalesAgreementSourceType,
  SalesAgreementStatus,
  SalesCatalogBillingBehavior,
  SalesInvoiceDeliveryMethod,
  SalesInvoiceLineItem,
} from '../../../utils/models/Sales';
import { buildTermsContent, getTermDescription } from '../../../utils/models/TermsTemplate';
import { salesCatalogCollection, saveSalesModel } from '../../../utils/sales/salesFirestore';
import { getTerms, listenTermsTemplates } from '../../../utils/terms/termsTemplateFirestore';
import {
  billingFrequencyOptions,
  formatBillingFrequency,
  formatServiceFrequency,
  paymentTermsOptions,
  rateTypeOptions,
  serviceFrequencyOptions,
} from '../../../utils/sales/agreementCadence';
import { sortDosageTemplates } from '../../../utils/dosageItemLinks';
import { applyTermsTemplateAgreementDefaults, termsTemplateDefaultsFromAgreementDraft } from '../../../utils/terms/termsTemplateAgreementDefaults';
import ChemicalDosagePicker from './ChemicalDosagePicker';
import SalesCatalogItems from './SalesCatalogItems';
import TermsTemplateEditorDialog from '../settings/TermsTemplateEditorDialog';
import useCompanyPermissions from '../../../hooks/useCompanyPermissions';
import {
  FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID,
  SEND_SERVICE_AGREEMENTS_PERMISSION_ID,
  SERVICE_AGREEMENTS_PERMISSION_ID,
} from '../../../utils/companyPermissions';

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

const formatCurrency = (amountCents = 0) => currencyFormatter.format((Number(amountCents) || 0) / 100);

const centsToInput = (amountCents = 0) => ((Number(amountCents) || 0) / 100).toFixed(2);

const moneyInputToCents = (value) => Math.round((Number(value) || 0) * 100);

const labelize = (value) => {
  if (!value) return 'Unknown';
  return String(value)
    .replace(/([A-Z])/g, ' $1')
    .replace(/[_-]/g, ' ')
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
};

const chemicalBillingModeOptions = [
  { value: SalesAgreementChemicalBillingMode.includedAll, label: 'Chemicals Included In Service' },
  { value: SalesAgreementChemicalBillingMode.billAllSeparately, label: 'Bill All Chemicals Separately' },
  { value: SalesAgreementChemicalBillingMode.mixed, label: 'Mixed Chemical Billing' },
];

const ChemicalBillingMixedSelectionMode = Object.freeze({
  separatelyBilled: 'separatelyBilled',
  included: 'included',
});

const mixedChemicalBillingSelectionOptions = [
  {
    value: ChemicalBillingMixedSelectionMode.separatelyBilled,
    label: 'Select dosages excluded and billed separately',
  },
  {
    value: ChemicalBillingMixedSelectionMode.included,
    label: 'Select dosages included in service',
  },
];

const normalizeCommaList = (value) => (
  Array.from(new Set(
    (Array.isArray(value) ? value : String(value || '').split(/[\n,]/))
      .map((item) => String(item || '').trim())
      .filter(Boolean)
  ))
);

const termDescription = (term) => {
  if (typeof term === 'string') return term;
  return getTermDescription(term);
};

const termLineId = () => `term_${Date.now()}_${Math.random().toString(16).slice(2)}`;

const normalizeAgreementTerms = (terms = []) => {
  if (!Array.isArray(terms)) return [];

  return terms
    .map((term, index) => ({
      id: typeof term === 'object' && term?.id ? term.id : `agreement_term_${index}`,
      description: termDescription(term),
    }))
    .filter((term) => term.description.trim());
};

const blankLineItem = () => ({
  id: `sili_${Date.now()}_${Math.random().toString(16).slice(2)}`,
  catalogItemId: '',
  sourceType: 'manual',
  sourceId: '',
  name: '',
  description: '',
  quantity: '1',
  unitAmount: '0.00',
  taxable: false,
  type: 'manual',
  stripeProductId: '',
  stripePriceId: '',
  metadata: {},
});

const fieldRecommendationFromServiceStop = (serviceStop = {}) => {
  const workflow = serviceStop.fieldEstimateWorkflow || {};
  const recommendation = workflow.initialSurveyRecommendation || workflow.serviceAgreementRecommendation || {};
  const recommendedPriceCents = Number(
    recommendation.recommendedPriceCents ??
    serviceStop.recommendedServiceAgreementPriceCents ??
    serviceStop.fieldRecommendedServiceAgreementPriceCents ??
    0
  );

  return {
    recommendedPriceCents,
    rateType: recommendation.rateType || serviceStop.recommendedServiceAgreementRateType || '',
    notes: recommendation.notes || serviceStop.recommendedServiceAgreementNotes || '',
    recommendedByUserName: recommendation.recommendedByUserName || serviceStop.recommendedServiceAgreementByUserName || '',
  };
};

const lineItemDraftFromFieldRecommendation = (recommendation = {}, sourceServiceStopId = '') => ({
  ...blankLineItem(),
  sourceType: 'fieldServiceStopRecommendation',
  sourceId: sourceServiceStopId,
  name: 'Recommended Service Plan',
  description: recommendation.notes || 'Field recommended service agreement price',
  unitAmount: centsToInput(recommendation.recommendedPriceCents),
  type: 'service',
  metadata: {
    sourceServiceStopId,
    recommendedByUserName: recommendation.recommendedByUserName || '',
  },
});

const lineItemUnitAmountCents = (item = {}) => (
  item.unitAmount === undefined ? Number(item.unitAmountCents || 0) : moneyInputToCents(item.unitAmount)
);

const lineItemDraftForSave = (item = {}) => {
  const quantity = Math.max(Number(item.quantity) || 0, 0);
  const unitAmountCents = lineItemUnitAmountCents(item);

  return {
    id: item.id,
    catalogItemId: item.catalogItemId || '',
    sourceType: item.sourceType || 'manual',
    sourceId: item.sourceId || '',
    name: (item.name || item.description || 'Service').trim(),
    description: (item.description || '').trim(),
    quantity,
    unitAmountCents,
    totalAmountCents: Math.round(unitAmountCents * quantity),
    taxable: Boolean(item.taxable),
    type: item.type || 'manual',
    stripeProductId: item.stripeProductId || '',
    stripePriceId: item.stripePriceId || '',
    metadata: item.metadata || {},
  };
};

const normalizeLineItemsForSave = (items = []) => (
  (Array.isArray(items) ? items : [])
    .filter((item) => item.catalogItemId || item.name?.trim() || item.description?.trim() || lineItemUnitAmountCents(item))
    .map(lineItemDraftForSave)
    .filter((item) => item.name && item.quantity > 0)
);

const catalogLineItemDraft = (catalogItem, quantityValue) => {
  const quantity = Math.max(Number(quantityValue || catalogItem.defaultQuantity || 1), 0);
  const unitAmountCents = Number(catalogItem.unitAmountCents || 0);
  const lineItem = new SalesInvoiceLineItem({
    catalogItemId: catalogItem.id,
    sourceType: catalogItem.sourceType || '',
    sourceId: catalogItem.sourceId || '',
    name: catalogItem.name || '',
    description: catalogItem.description || '',
    quantity,
    unitAmountCents,
    totalAmountCents: Math.round(unitAmountCents * quantity),
    taxable: Boolean(catalogItem.taxable),
    type: catalogItem.type || '',
    stripeProductId: catalogItem.stripeProductId || '',
    stripePriceId: catalogItem.stripePriceId || '',
    metadata: {
      billingBehavior: catalogItem.billingBehavior || SalesCatalogBillingBehavior.oneTime,
      currency: catalogItem.currency || 'usd',
    },
  });

  return {
    id: lineItem.id,
    catalogItemId: lineItem.catalogItemId,
    sourceType: lineItem.sourceType,
    sourceId: lineItem.sourceId,
    name: lineItem.name,
    description: lineItem.description,
    quantity: String(lineItem.quantity || 1),
    unitAmount: centsToInput(lineItem.unitAmountCents),
    taxable: lineItem.taxable,
    type: lineItem.type,
    stripeProductId: lineItem.stripeProductId,
    stripePriceId: lineItem.stripePriceId,
    metadata: lineItem.metadata,
  };
};

const deriveChemicalBillingFields = (form = {}) => {
  const selectedChemicalBillingMode = form.chemicalBillingMode || SalesAgreementChemicalBillingMode.includedAll;
  const selectedMixedChemicalBillingMode = form.chemicalBillingMixedSelectionMode
    || ChemicalBillingMixedSelectionMode.separatelyBilled;
  const shouldPersistIncludedChemicalSelections = selectedChemicalBillingMode === SalesAgreementChemicalBillingMode.mixed
    && selectedMixedChemicalBillingMode === ChemicalBillingMixedSelectionMode.included;
  const shouldPersistSeparatelyBilledChemicalSelections = selectedChemicalBillingMode === SalesAgreementChemicalBillingMode.mixed
    && selectedMixedChemicalBillingMode === ChemicalBillingMixedSelectionMode.separatelyBilled;

  return {
    chemicalBillingMode: selectedChemicalBillingMode,
    chemicalBillingMixedSelectionMode: selectedChemicalBillingMode === SalesAgreementChemicalBillingMode.mixed
      ? selectedMixedChemicalBillingMode
      : '',
    includedChemicalKeywords: [],
    includedChemicalIds: shouldPersistIncludedChemicalSelections
      ? normalizeCommaList(form.includedChemicalIds)
      : [],
    separatelyBilledChemicalKeywords: [],
    separatelyBilledChemicalIds: shouldPersistSeparatelyBilledChemicalSelections
      ? normalizeCommaList(form.separatelyBilledChemicalIds)
      : [],
    customerPurchasedChemicalKeywords: [],
    customerPurchasedChemicalIds: normalizeCommaList(form.customerPurchasedChemicalIds),
    chemicalBillingNotes: String(form.chemicalBillingNotes || '').trim(),
  };
};

const deriveInternalPnlFields = () => ({
  pnlIncludeInReports: true,
  pnlChemicalCostMode: SalesAgreementPnlChemicalCostMode.includeAll,
  pnlExcludedChemicalKeywords: [],
  pnlExcludedChemicalIds: [],
  pnlExcludeCustomerPurchasedChemicals: true,
});

const customerDisplayName = (customer = {}) => {
  if (customer.displayAsCompany) {
    return customer.company || customer.companyName || customer.name || 'Customer';
  }

  return (
    customer.customerName ||
    customer.name ||
    `${customer.firstName || ''} ${customer.lastName || ''}`.trim() ||
    customer.company ||
    customer.email ||
    'Customer'
  );
};

const customerPhone = (customer = {}) => (
  customer.phoneNumber ||
  customer.phone ||
  customer.mainContact?.phoneNumber ||
  customer.contact?.phoneNumber ||
  ''
);

const customerAddressLine = (customer = {}) => {
  const address = customer.billingAddress || customer.address || {};
  return [
    address.streetAddress || customer.streetAddress,
    address.city || customer.city,
    address.state || customer.state,
    address.zip || customer.zip,
  ]
    .filter(Boolean)
    .join(' ');
};

const customerUserId = (customer = {}) => (
  customer.customerUserId ||
  customer.userId ||
  customer.linkedCustomerUserId ||
  customer.linkedHomeownerUserId ||
  (Array.isArray(customer.linkedCustomerIds) ? customer.linkedCustomerIds[0] : null) ||
  null
);

const customerRelationshipId = (customer = {}) => (
  customer.relationshipId ||
  customer.customerCompanyRelationshipId ||
  customer.linkedRelationshipId ||
  ''
);

const leadCustomerId = (lead = {}) => (
  lead?.companyCustomerId ||
  lead?.customerId ||
  ''
);

const leadServiceLocationId = (lead = {}) => (
  lead?.companyServiceLocationId ||
  lead?.serviceLocationId ||
  ''
);

const normalizeLeadStatusKey = (value = '') => (
  String(value || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '')
);

const shouldMoveLeadToInProgress = (lead = {}) => {
  const statusKey = normalizeLeadStatusKey(lead.status || lead.leadStatus);
  const agreementStatusKey = normalizeLeadStatusKey(lead.serviceAgreementStatus);

  return !['cancelled', 'canceled'].includes(statusKey) && agreementStatusKey !== SalesAgreementStatus.accepted;
};

const locationAddress = (location = {}) => {
  const address = location.address || location.billingAddress || {};
  return {
    streetAddress: address.streetAddress || location.streetAddress || '',
    address02: address.address02 || location.address02 || '',
    city: address.city || location.city || '',
    state: address.state || location.state || '',
    zip: address.zip || location.zip || '',
  };
};

const locationLabel = (location = {}) => {
  const address = locationAddress(location);
  return [
    location.nickName || location.name,
    address.streetAddress,
    address.city,
    address.state,
    address.zip,
  ]
    .filter(Boolean)
    .join(' ');
};

const toInputDate = (date) => {
  if (!date) return '';
  const value = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) return '';
  return value.toISOString().split('T')[0];
};

const dateFromInput = (value) => {
  if (!value) return null;
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? null : date;
};

const selectTheme = (theme) => ({
  ...theme,
  borderRadius: 6,
  colors: {
    ...theme.colors,
    primary25: '#EFF6FF',
    primary: '#2563EB',
    neutral20: '#CBD5E1',
    neutral30: '#94A3B8',
  },
});

const selectStyles = {
  control: (base, state) => ({
    ...base,
    minHeight: 40,
    borderColor: state.isFocused ? '#2563EB' : '#CBD5E1',
    boxShadow: state.isFocused ? '0 0 0 2px rgba(37, 99, 235, 0.15)' : 'none',
    '&:hover': {
      borderColor: state.isFocused ? '#2563EB' : '#94A3B8',
    },
  }),
  menu: (base) => ({
    ...base,
    zIndex: 40,
  }),
};


const readDraft = (key) => {
  if (!key) return null;
  try {
    const draft = JSON.parse(window.localStorage.getItem(key));
    return draft?.form && Array.isArray(draft.lineItems) ? draft : null;
  } catch {
    return null;
  }
};

const CreateSalesAgreement = () => {
  const { recentlySelectedCompany, currentUser, user, currentuser, dataBaseUser } = useContext(Context);
  const activeUser = currentUser || user || currentuser;
  const activeUserId = activeUser?.uid || activeUser?.id || dataBaseUser?.id || '';
  const [params] = useSearchParams();
  const sourceLeadId = params.get('leadId') || '';
  const sourceServiceStopId = params.get('serviceStopId') || params.get('inspectionServiceStopId') || '';
  const queryCustomerId = params.get('customerId') || '';
  const queryServiceLocationId = params.get('serviceLocationId') || '';
  const scope = JSON.stringify([activeUserId, recentlySelectedCompany, sourceLeadId, sourceServiceStopId, queryCustomerId, queryServiceLocationId]);
  return (
    <AgreementDraftForm
      key={scope}
      draftKey={activeUserId && recentlySelectedCompany ? `dripdrop:agreement-draft:v1:${scope}` : ''}
      activeUserId={activeUserId}
      sourceLeadId={sourceLeadId}
      sourceServiceStopId={sourceServiceStopId}
      queryCustomerId={queryCustomerId}
      queryServiceLocationId={queryServiceLocationId}
    />
  );
};

const AgreementDraftForm = ({
  draftKey, activeUserId, sourceLeadId, sourceServiceStopId, queryCustomerId, queryServiceLocationId,
}) => {
  const navigate = useNavigate();
  const { can } = useCompanyPermissions();
  const { recentlySelectedCompany, recentlySelectedCompanyName } = useContext(Context);
  const [recoveredDraft] = useState(() => readDraft(draftKey));
  const [hasLocalEdits, setHasLocalEdits] = useState(Boolean(recoveredDraft));
  const [localSaveStatus, setLocalSaveStatus] = useState(recoveredDraft ? 'Draft recovered on this device.' : '');
  const draftId = useRef('');
  const saveInProgress = useRef(false);
  const savedToCompany = useRef(false);
  const [companyDraftSaved, setCompanyDraftSaved] = useState(false);

  const [customers, setCustomers] = useState([]);
  const [serviceLocations, setServiceLocations] = useState([]);
  const [catalogItems, setCatalogItems] = useState([]);
  const [dosageTemplates, setDosageTemplates] = useState([]);
  const [termsTemplates, setTermsTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadingTermsTemplates, setLoadingTermsTemplates] = useState(false);
  const [termsLoading, setTermsLoading] = useState(false);
  const [applyingTermsTemplate, setApplyingTermsTemplate] = useState(false);
  const [loadingDosageTemplates, setLoadingDosageTemplates] = useState(false);
  const [saving, setSaving] = useState(false);
  const [selectedCatalogItemId, setSelectedCatalogItemId] = useState('');
  const [selectedCatalogQuantity, setSelectedCatalogQuantity] = useState('1');
  const [showCatalogItemSelector, setShowCatalogItemSelector] = useState(false);
  const [lineItems, setLineItems] = useState(recoveredDraft?.lineItems || []);
  const [sourceLead, setSourceLead] = useState(null);
  const [sourceServiceStop, setSourceServiceStop] = useState(null);
  const [sourceContextLoaded, setSourceContextLoaded] = useState(false);
  const [sourcePrefillApplied, setSourcePrefillApplied] = useState(Boolean(recoveredDraft));
  const [templateEditor, setTemplateEditor] = useState(null);
  const templateEditorOpen = useRef(false);
  const appliedTemplateTerms = useRef(recoveredDraft?.form.termsTemplateId
    ? `${recentlySelectedCompany}/${recoveredDraft.form.termsTemplateId}` : '');
  const [catalogEditor, setCatalogEditor] = useState(null);
  const canCreateCatalogItem = ['24', '28', '72', '404', '920'].some((permission) => can(permission));
  const canEditCatalogItem = can('404');

  useEffect(() => {
    templateEditorOpen.current = false;
    setTemplateEditor(null);
    setCatalogEditor(null);
  }, [recentlySelectedCompany]);

  const [form, setForm] = useState(() => ({
    title: '',
    description: '',
    customerId: '',
    email: '',
    serviceLocationIds: [],
    termsTemplateId: '',
    termsTemplateName: '',
    termsTemplateDescription: '',
    terms: '',
    termsList: [],
    serviceCadence: 'weekly',
    serviceCadenceCount: '1',
    billingFrequency: 'monthly',
    billingFrequencyCount: '1',
    rateType: 'perMonth',
    paymentTerms: 'dueOnReceipt',
    invoiceDeliveryMethod: SalesInvoiceDeliveryMethod.email,
    firstInvoiceSendAt: toInputDate(new Date()),
    manualBillingAutoSendEnabled: false,
    chemicalBillingMode: SalesAgreementChemicalBillingMode.includedAll,
    chemicalBillingMixedSelectionMode: ChemicalBillingMixedSelectionMode.separatelyBilled,
    includedChemicalIds: [],
    separatelyBilledChemicalIds: [],
    customerPurchasedChemicalIds: [],
    chemicalBillingNotes: '',
    startDate: toInputDate(new Date()),
    expiresAt: '',
    atWill: true,
    ...recoveredDraft?.form,
  }));

  useEffect(() => {
    if (!draftKey || !hasLocalEdits || savedToCompany.current) return;
    try {
      window.localStorage.setItem(draftKey, JSON.stringify({ form, lineItems }));
      setLocalSaveStatus('Changes saved on this device.');
    } catch {
      setLocalSaveStatus('This browser could not save a recovery copy.');
    }
  }, [draftKey, form, hasLocalEdits, lineItems]);

  const editForm = (update) => {
    setHasLocalEdits(true);
    setForm(update);
  };
  const editLineItems = (update) => {
    setHasLocalEdits(true);
    setLineItems(update);
  };

  const usesServiceOnboarding = form.rateType === 'perMonth' && form.billingFrequency === 'monthly' && Number(form.billingFrequencyCount || 1) === 1;

  useEffect(() => {
    if (!recentlySelectedCompany) {
      setCustomers([]);
      setServiceLocations([]);
      setCatalogItems([]);
      setLoading(false);
      return undefined;
    }

    setLoading(true);
    let firstSnapshotsRemaining = 3;
    const markLoaded = () => {
      firstSnapshotsRemaining -= 1;
      if (firstSnapshotsRemaining <= 0) setLoading(false);
    };

    const unsubscribes = [
      onSnapshot(
        collection(db, 'companies', recentlySelectedCompany, 'customers'),
        (snapshot) => {
          const nextCustomers = snapshot.docs
            .map((customerDoc) => ({ id: customerDoc.id, ...customerDoc.data() }))
            .filter((customer) => customer.active !== false)
            .sort((left, right) => customerDisplayName(left).localeCompare(customerDisplayName(right)));
          setCustomers(nextCustomers);
          markLoaded();
        },
        (error) => {
          console.error('Unable to load customers for sales agreement', error);
          toast.error('Failed to load customers.');
          setLoading(false);
        }
      ),
      onSnapshot(
        collection(db, 'companies', recentlySelectedCompany, 'serviceLocations'),
        (snapshot) => {
          const nextLocations = snapshot.docs
            .map((locationDoc) => ({ id: locationDoc.id, ...locationDoc.data() }))
            .sort((left, right) => locationLabel(left).localeCompare(locationLabel(right)));
          setServiceLocations(nextLocations);
          markLoaded();
        },
        (error) => {
          console.error('Unable to load service locations for sales agreement', error);
          toast.error('Failed to load service locations.');
          setLoading(false);
        }
      ),
      onSnapshot(
        salesCatalogCollection(db, recentlySelectedCompany),
        (snapshot) => {
          const nextItems = snapshot.docs
            .map((itemDoc) => ({ id: itemDoc.id, ...itemDoc.data() }))
            .filter((item) => item.active !== false)
            .sort((left, right) => String(left.name || '').localeCompare(String(right.name || '')));
          setCatalogItems(nextItems);
          setSelectedCatalogItemId((current) => current || nextItems[0]?.id || '');
          markLoaded();
        },
        (error) => {
          console.error('Unable to load sales catalog for agreement', error);
          toast.error('Failed to load sales catalog.');
          setLoading(false);
        }
      ),
    ];

    return () => unsubscribes.forEach((unsubscribe) => unsubscribe());
  }, [recentlySelectedCompany]);

  useEffect(() => {
    if (!recentlySelectedCompany) {
      setDosageTemplates([]);
      setLoadingDosageTemplates(false);
      return undefined;
    }

    setLoadingDosageTemplates(true);

    return onSnapshot(
      collection(db, 'companies', recentlySelectedCompany, 'settings', 'dosages', 'dosages'),
      (snapshot) => {
        const templates = snapshot.docs.map((templateDoc) => ({
          id: templateDoc.id,
          ...templateDoc.data(),
        }));
        setDosageTemplates(sortDosageTemplates(templates));
        setLoadingDosageTemplates(false);
      },
      (error) => {
        console.error('Unable to load dosage templates for sales agreement', error);
        toast.error('Failed to load dosage templates.');
        setDosageTemplates([]);
        setLoadingDosageTemplates(false);
      }
    );
  }, [recentlySelectedCompany]);

  useEffect(() => {
    setSourceLead(null);
    setSourceServiceStop(null);
    setSourceContextLoaded(false);

    if (!recentlySelectedCompany || (!sourceLeadId && !sourceServiceStopId)) {
      setSourceContextLoaded(true);
      return undefined;
    }

    let isActive = true;

    const loadSourceRecords = async () => {
      try {
        if (sourceLeadId) {
          const leadSnap = await getDoc(doc(db, 'homeownerServiceRequests', sourceLeadId));
          if (isActive && leadSnap.exists() && leadSnap.data().companyId === recentlySelectedCompany) {
            setSourceLead({ id: leadSnap.id, ...leadSnap.data() });
          }
        }

        if (sourceServiceStopId) {
          const stopSnap = await getDoc(doc(db, 'companies', recentlySelectedCompany, 'serviceStops', sourceServiceStopId));
          if (isActive && stopSnap.exists()) {
            setSourceServiceStop({ id: stopSnap.id, ...stopSnap.data() });
          }
        }
      } catch (error) {
        console.error('Unable to load agreement source records', error);
        if (isActive) toast.error(userFacingErrorMessage(error, 'Failed to load the lead or survey context for this agreement.'));
      } finally {
        if (isActive) setSourceContextLoaded(true);
      }
    };

    loadSourceRecords();

    return () => {
      isActive = false;
    };
  }, [recentlySelectedCompany, sourceLeadId, sourceServiceStopId]);

  useEffect(() => {
    if (sourcePrefillApplied) return;
    if (loading || !sourceContextLoaded) return;
    if (!sourceLeadId && !sourceServiceStopId && !queryCustomerId && !queryServiceLocationId) return;

    const customerId = queryCustomerId || leadCustomerId(sourceLead) || sourceServiceStop?.customerId || '';
    const serviceLocationId = queryServiceLocationId || leadServiceLocationId(sourceLead) || sourceServiceStop?.serviceLocationId || '';
    const selectedPrefillCustomer = customers.find((customer) => customer.id === customerId) || null;
    const email = sourceLead?.homeownerEmail || selectedPrefillCustomer?.email || selectedPrefillCustomer?.billingEmail || '';
    const customerName = selectedPrefillCustomer ? customerDisplayName(selectedPrefillCustomer) : sourceLead?.customerName || sourceServiceStop?.customerName || '';
    const title = sourceLead?.serviceName
      ? `${sourceLead.serviceName} Service Agreement`
      : customerName
        ? `${customerName} Service Agreement`
        : '';
    const description = sourceLead?.serviceDescription || sourceServiceStop?.description || '';
    const fieldRecommendation = fieldRecommendationFromServiceStop(sourceServiceStop || {});
    const recommendationRateType = fieldRecommendation.rateType || '';
    const oneTimeRecommendation = recommendationRateType === 'oneTime';

    setForm((current) => ({
      ...current,
      customerId: current.customerId || customerId,
      email: current.email || email,
      serviceLocationIds: current.serviceLocationIds.length
        ? current.serviceLocationIds
        : serviceLocationId ? [serviceLocationId] : [],
      title: current.title || title,
      description: current.description || [description, fieldRecommendation.notes].filter(Boolean).join('\n\n'),
      rateType: recommendationRateType || current.rateType,
      billingFrequency: oneTimeRecommendation ? 'oneTime' : current.billingFrequency,
      serviceCadence: oneTimeRecommendation ? 'oneTime' : current.serviceCadence,
    }));
    if (fieldRecommendation.recommendedPriceCents > 0) {
      setLineItems((current) => (
        current.length
          ? current
          : [lineItemDraftFromFieldRecommendation(fieldRecommendation, sourceServiceStopId)]
      ));
    }
    setSourcePrefillApplied(true);
  }, [
    customers,
    loading,
    queryCustomerId,
    queryServiceLocationId,
    sourceContextLoaded,
    sourceLead,
    sourceLeadId,
    sourcePrefillApplied,
    sourceServiceStop,
    sourceServiceStopId,
  ]);

  useEffect(() => {
    if (!recentlySelectedCompany) {
      setTermsTemplates([]);
      setLoadingTermsTemplates(false);
      return undefined;
    }

    setLoadingTermsTemplates(true);

    return listenTermsTemplates(
      recentlySelectedCompany,
      (templates) => {
        setTermsTemplates(templates);
        setLoadingTermsTemplates(false);
        setForm((current) => {
          // Opening an editor must not change the agreement, even if a local save snapshot arrives.
          if (recoveredDraft || templateEditorOpen.current || current.terms.trim() || current.termsList.length) return current;
          const nextTemplateId = current.termsTemplateId || templates[0]?.id || '';
          const nextTemplate = templates.find((template) => template.id === nextTemplateId) || null;
          const shouldApplyTemplate = !current.termsTemplateId && nextTemplate;

          return {
            ...applyTermsTemplateAgreementDefaults(
              {
                ...current,
                termsTemplateId: nextTemplateId,
                termsTemplateName: shouldApplyTemplate ? nextTemplate.name || '' : current.termsTemplateName,
                termsTemplateDescription: shouldApplyTemplate
                  ? nextTemplate.description || ''
                  : current.termsTemplateDescription,
                terms: shouldApplyTemplate ? nextTemplate.content || '' : current.terms,
              },
              shouldApplyTemplate ? nextTemplate : {}
            ),
          };
        });
      },
      (error) => {
        console.error('Unable to load terms templates for agreement', error);
        toast.error('Failed to load terms templates.');
        setLoadingTermsTemplates(false);
      }
    );
  }, [recentlySelectedCompany, recoveredDraft]);

  useEffect(() => {
    if (!recentlySelectedCompany || !form.termsTemplateId) {
      appliedTemplateTerms.current = '';
      setTermsLoading(false);
      return undefined;
    }
    if (appliedTemplateTerms.current === `${recentlySelectedCompany}/${form.termsTemplateId}`) return undefined;

    let isActive = true;
    const templateId = form.termsTemplateId;
    setTermsLoading(true);

    getTerms(recentlySelectedCompany, templateId)
      .then((terms) => {
        if (!isActive) return;
        setForm((current) => {
          if (current.termsTemplateId !== templateId) return current;
          return {
            ...current,
            termsList: normalizeAgreementTerms(terms),
          };
        });
      })
      .catch((error) => {
        console.error('Unable to load selected agreement terms', error);
        if (isActive) toast.error('Failed to load selected template terms.');
      })
      .finally(() => {
        if (isActive) setTermsLoading(false);
      });

    return () => {
      isActive = false;
    };
  }, [form.termsTemplateId, recentlySelectedCompany]);

  const selectedCompanyName = recentlySelectedCompanyName || 'Selected company';
  const selectedCustomer = useMemo(
    () => customers.find((customer) => customer.id === form.customerId) || null,
    [customers, form.customerId]
  );
  const customerOptions = useMemo(
    () => customers.map((customer) => {
      const name = customerDisplayName(customer);
      const email = customer.email || customer.billingEmail || '';
      const phone = customerPhone(customer);
      const address = customerAddressLine(customer);

      return {
        value: customer.id,
        label: [name, email].filter(Boolean).join(' - '),
        name,
        email,
        phone,
        address,
        searchText: [name, email, phone, address, customer.id].filter(Boolean).join(' '),
      };
    }),
    [customers]
  );
  const selectedCustomerOption = useMemo(
    () => customerOptions.find((option) => option.value === form.customerId) || null,
    [customerOptions, form.customerId]
  );
  const selectedTemplate = useMemo(
    () => termsTemplates.find((template) => template.id === form.termsTemplateId) || null,
    [form.termsTemplateId, termsTemplates]
  );
  const customerLocations = useMemo(() => {
    if (!form.customerId) return [];
    return serviceLocations.filter((location) => location.customerId === form.customerId);
  }, [form.customerId, serviceLocations]);
  const selectedLocations = useMemo(
    () => customerLocations.filter((location) => form.serviceLocationIds.includes(location.id)),
    [customerLocations, form.serviceLocationIds]
  );
  const selectedCatalogItem = useMemo(
    () => catalogItems.find((item) => item.id === selectedCatalogItemId) || null,
    [catalogItems, selectedCatalogItemId]
  );
  const termsContent = useMemo(
    () => buildTermsContent({ content: form.terms }, form.termsList),
    [form.terms, form.termsList]
  );
  const saveReadyLineItems = useMemo(
    () => normalizeLineItemsForSave(lineItems),
    [lineItems]
  );
  const subtotalAmountCents = useMemo(
    () => saveReadyLineItems.reduce((total, item) => total + item.totalAmountCents, 0),
    [saveReadyLineItems]
  );
  const taxAmountCents = 0;
  const totalAmountCents = subtotalAmountCents + taxAmountCents;

  const handleFieldChange = (field, value) => {
    editForm((current) => ({
      ...current,
      [field]: value,
    }));
  };

  const openTemplateEditor = (template = null, initialDraft = null) => {
    if (!recentlySelectedCompany || !can(template ? '884' : '882')) return;
    templateEditorOpen.current = true;
    setTemplateEditor({ template, initialDraft });
  };

  const closeTemplateEditor = () => {
    templateEditorOpen.current = false;
    setTemplateEditor(null);
  };

  const handleTemplateSaved = (template, templateTerms) => {
    appliedTemplateTerms.current = `${recentlySelectedCompany}/${template.id}`;
    setTermsTemplates((current) => [...current.filter((item) => item.id !== template.id), template]
      .sort((left, right) => left.name.localeCompare(right.name)));
    editForm((current) => applyTermsTemplateAgreementDefaults({
      ...current,
      termsTemplateId: template.id,
      termsTemplateName: template.name,
      termsTemplateDescription: template.description,
      terms: template.content,
      termsList: normalizeAgreementTerms(templateTerms),
    }, template));
    closeTemplateEditor();
    toast.success('Template saved and applied to this agreement.');
  };

  const handleCatalogSaved = (item) => {
    setCatalogItems((current) => [...current.filter((entry) => entry.id !== item.id), item]
      .sort((left, right) => left.name.localeCompare(right.name)));
    setSelectedCatalogItemId(item.id);
    setSelectedCatalogQuantity(String(item.defaultQuantity || 1));
    setShowCatalogItemSelector(true);
    setCatalogEditor(null);
  };

  const applyTermsTemplateToForm = async (templateId) => {
    const template = termsTemplates.find((item) => item.id === templateId) || null;

    if (!templateId) {
      editForm((current) => ({
        ...current,
        termsTemplateId: '',
        termsTemplateName: '',
        termsTemplateDescription: '',
        terms: '',
        termsList: [],
      }));
      return;
    }

    if (!template) {
      toast.error('Select a saved terms template.');
      return;
    }

    setApplyingTermsTemplate(true);

    try {
      const templateTerms = recentlySelectedCompany ? await getTerms(recentlySelectedCompany, template.id) : [];
      appliedTemplateTerms.current = `${recentlySelectedCompany}/${template.id}`;
      editForm((current) => (
        applyTermsTemplateAgreementDefaults(
          {
            ...current,
            termsTemplateId: templateId,
            termsTemplateName: template.name || '',
            termsTemplateDescription: template.description || '',
            terms: template.content || '',
            termsList: normalizeAgreementTerms(templateTerms),
          },
          template
        )
      ));
    } catch (error) {
      console.error('Unable to apply terms template to new agreement', error);
      toast.error(userFacingErrorMessage(error, 'Failed to apply selected agreement template.'));
    } finally {
      setApplyingTermsTemplate(false);
    }
  };

  const updateChemicalBillingMode = (value) => {
    editForm((current) => {
      const mixedSelectionMode = current.chemicalBillingMixedSelectionMode
        || ChemicalBillingMixedSelectionMode.separatelyBilled;
      const isMixed = value === SalesAgreementChemicalBillingMode.mixed;
      const keepIncludedSelections = isMixed
        && mixedSelectionMode === ChemicalBillingMixedSelectionMode.included;
      const keepSeparatelyBilledSelections = isMixed
        && mixedSelectionMode === ChemicalBillingMixedSelectionMode.separatelyBilled;

      return {
        ...current,
        chemicalBillingMode: value,
        includedChemicalIds: keepIncludedSelections ? current.includedChemicalIds : [],
        separatelyBilledChemicalIds: keepSeparatelyBilledSelections ? current.separatelyBilledChemicalIds : [],
      };
    });
  };

  const updateChemicalBillingMixedSelectionMode = (value) => {
    editForm((current) => ({
      ...current,
      chemicalBillingMixedSelectionMode: value,
      includedChemicalIds: value === ChemicalBillingMixedSelectionMode.included
        ? current.includedChemicalIds
        : [],
      separatelyBilledChemicalIds: value === ChemicalBillingMixedSelectionMode.separatelyBilled
        ? current.separatelyBilledChemicalIds
        : [],
    }));
  };

  const handleCustomerChange = (customerId) => {
    const customer = customers.find((item) => item.id === customerId);

    editForm((current) => ({
      ...current,
      customerId,
      email: customer?.email || customer?.billingEmail || '',
      serviceLocationIds: [],
      title: current.title || (customer ? `${customerDisplayName(customer)} Service Agreement` : ''),
    }));
  };

  const formatCustomerOption = (option, meta) => {
    if (meta.context === 'value') {
      return option.name;
    }

    return (
      <div>
        <p className="font-semibold text-slate-900">{option.name}</p>
        <p className="text-xs text-slate-500">
          {[option.email, option.phone, option.address].filter(Boolean).join(' | ') || 'No contact details saved'}
        </p>
      </div>
    );
  };

  const toggleServiceLocation = (locationId) => {
    editForm((current) => {
      const selected = new Set(current.serviceLocationIds);
      if (selected.has(locationId)) {
        selected.delete(locationId);
      } else {
        selected.add(locationId);
      }

      return {
        ...current,
        serviceLocationIds: Array.from(selected),
      };
    });
  };

  const updateLineItem = (lineItemId, field, value) => {
    editLineItems((current) => current.map((item) => (
      item.id === lineItemId ? { ...item, [field]: value } : item
    )));
  };

  const addManualLineItem = () => {
    editLineItems((current) => [...current, blankLineItem()]);
    setShowCatalogItemSelector(false);
  };

  const addCatalogLineItem = (catalogItem = selectedCatalogItem, quantityValue = selectedCatalogQuantity) => {
    if (!catalogItem) {
      toast.error('Select a catalog item first.');
      return;
    }

    const quantity = Math.max(Number(quantityValue || catalogItem.defaultQuantity || 1), 0);

    if (!quantity) {
      toast.error('Quantity must be greater than zero.');
      return;
    }

    editLineItems((current) => [...current, catalogLineItemDraft(catalogItem, quantity)]);
    setSelectedCatalogQuantity(String(catalogItem.defaultQuantity || 1));
  };

  const removeLineItem = (lineItemId) => {
    editLineItems((current) => current.filter((item) => item.id !== lineItemId));
  };

  const updateTermLine = (termId, value) => {
    editForm((current) => ({
      ...current,
      termsList: (current.termsList || []).map((term) => (
        term.id === termId ? { ...term, description: value } : term
      )),
    }));
  };

  const addTermLine = () => {
    editForm((current) => ({
      ...current,
      termsList: [
        ...(current.termsList || []),
        { id: termLineId(), description: '' },
      ],
    }));
  };

  const removeTermLine = (termId) => {
    editForm((current) => ({
      ...current,
      termsList: (current.termsList || []).filter((term) => term.id !== termId),
    }));
  };

  const serviceLocationSnapshot = (location) => {
    const address = locationAddress(location);
    return {
      id: location.id,
      nickName: location.nickName || location.name || '',
      streetAddress: address.streetAddress,
      address02: address.address02,
      city: address.city,
      state: address.state,
      zip: address.zip,
    };
  };

  const missingDraftFields = [
    !selectedCustomer && 'customer',
    !selectedLocations.length && 'service location',
    !form.title.trim() && 'title',
  ].filter(Boolean);
  const missingEmailFields = [
    !saveReadyLineItems.length && 'a service or product',
    !termsContent.trim() && 'agreement terms',
  ].filter(Boolean);
  const canViewSavedDraft = [SERVICE_AGREEMENTS_PERMISSION_ID, FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID, '404'].some(id => can(id));
  const canReviewEmail = canViewSavedDraft &&
    [SEND_SERVICE_AGREEMENTS_PERMISSION_ID, FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID, '404'].some(id => can(id));
  const canSave = recentlySelectedCompany && !loading && sourceContextLoaded && !missingDraftFields.length;
  const saveBusy = saving || applyingTermsTemplate || termsLoading || companyDraftSaved;

  const saveDraft = async ({ reviewEmail = false } = {}) => {
    if (saveInProgress.current || savedToCompany.current || saveBusy) return;
    if (!canSave) {
      toast.error('Choose a customer and service location and enter an agreement title.');
      return;
    }

    if (reviewEmail && (!canReviewEmail || missingEmailFields.length)) return;
    saveInProgress.current = true;
    setSaving(true);

    try {
      const agreementSourceType = sourceServiceStopId
        ? SalesAgreementSourceType.serviceAgreementSurvey
        : sourceLeadId
          ? SalesAgreementSourceType.lead
          : SalesAgreementSourceType.manual;
      const agreementSourceId = sourceServiceStopId || sourceLeadId || '';
      const chemicalBillingFields = deriveChemicalBillingFields(form);
      const pnlReportingFields = deriveInternalPnlFields(chemicalBillingFields);
      const nextTermsList = (form.termsList || [])
        .map((term) => String(term.description || '').trim())
        .filter(Boolean);
      const agreement = new SalesAgreement({
        id: draftId.current || undefined,
        onboardingWorkflowVersion: usesServiceOnboarding ? 1 : 0,
        companyId: recentlySelectedCompany,
        companyName: selectedCompanyName,
        customerId: form.customerId,
        customerUserId: customerUserId(selectedCustomer),
        relationshipId: customerRelationshipId(selectedCustomer),
        customerCompanyRelationshipId: customerRelationshipId(selectedCustomer),
        customerName: selectedCustomer ? customerDisplayName(selectedCustomer) : '',
        email: form.email.trim(),
        serviceLocationIds: selectedLocations.map((location) => location.id),
        serviceLocationSnapshots: selectedLocations.map(serviceLocationSnapshot),
        sourceType: agreementSourceType,
        sourceId: agreementSourceId,
        leadId: sourceLeadId || sourceLead?.id || '',
        serviceAgreementEstimateServiceStopId: sourceServiceStopId || '',
        inspectionServiceStopId: sourceServiceStopId || '',
        serviceStopIds: sourceServiceStopId ? [sourceServiceStopId] : [],
        title: form.title.trim(),
        description: form.description.trim(),
        terms: termsContent,
        termsTemplateId: selectedTemplate?.id || '',
        termsTemplateName: selectedTemplate?.name || '',
        termsTemplateDescription: selectedTemplate?.description || '',
        termsList: nextTermsList,
        lineItems: saveReadyLineItems,
        status: SalesAgreementStatus.draft,
        rateAmountCents: totalAmountCents,
        subtotalAmountCents,
        taxAmountCents,
        totalAmountCents,
        rateType: form.rateType,
        serviceCadence: form.serviceCadence,
        serviceCadenceCount: Number(form.serviceCadenceCount || 1),
        serviceFrequencyLabel: formatServiceFrequency(form),
        billingFrequency: form.billingFrequency,
        billingFrequencyCount: Number(form.billingFrequencyCount || 1),
        paymentTerms: form.paymentTerms,
        invoiceDeliveryMethod: form.invoiceDeliveryMethod,
        firstInvoiceSendAt: usesServiceOnboarding ? null : dateFromInput(form.firstInvoiceSendAt),
        manualBillingNextInvoiceAt: usesServiceOnboarding ? null : dateFromInput(form.firstInvoiceSendAt),
        manualBillingAutoSendEnabled: usesServiceOnboarding ? false : Boolean(form.manualBillingAutoSendEnabled),
        ...pnlReportingFields,
        ...chemicalBillingFields,
        startDate: dateFromInput(form.startDate),
        expiresAt: dateFromInput(form.expiresAt),
        atWill: Boolean(form.atWill),
        createdByUserId: activeUserId,
        emailDelivery: {},
      });

      draftId.current = agreement.id;
      await saveSalesModel(db, 'agreements', agreement);
      savedToCompany.current = true;
      setCompanyDraftSaved(true);
      if (draftKey) {
        try {
          window.localStorage.removeItem(draftKey);
        } catch {
          // The company draft is already saved.
        }
      }

      const linkUpdates = [];
      if (sourceLeadId) {
        const leadUpdate = {
          serviceAgreementId: agreement.id,
          serviceAgreementTitle: agreement.title,
          serviceAgreementStatus: agreement.status,
          updatedAt: serverTimestamp(),
        };

        if (shouldMoveLeadToInProgress(sourceLead || {})) {
          leadUpdate.status = 'In Progress';
          leadUpdate.leadStatus = 'In Progress';
          leadUpdate.dateCompleted = null;
          leadUpdate.lostReason = '';
          leadUpdate.cancelReason = '';
        }

        linkUpdates.push(updateDoc(doc(db, 'homeownerServiceRequests', sourceLeadId), leadUpdate));
      }
      if (sourceServiceStopId) {
        linkUpdates.push(updateDoc(doc(db, 'companies', recentlySelectedCompany, 'serviceStops', sourceServiceStopId), {
          serviceAgreementId: agreement.id,
          serviceAgreementTitle: agreement.title,
          leadId: sourceLeadId || sourceServiceStop?.leadId || '',
        }));
      }

      if (linkUpdates.length) {
        try {
          await Promise.all(linkUpdates);
        } catch (linkError) {
          console.error('Agreement created but source records were not linked', linkError);
          toast.error(userFacingErrorMessage(linkError, 'Agreement created, but the lead or survey link could not be updated.'));
        }
      }

      toast.success('Service agreement draft created.');
      if (canViewSavedDraft) {
        navigate(`/company/sales/agreements/${agreement.id}${reviewEmail ? '?send=1' : ''}`, { replace: true });
      }
    } catch (error) {
      console.error('Unable to save service agreement draft', error);
      toast.error(userFacingErrorMessage(error, 'Failed to save service agreement draft.'));
    } finally {
      saveInProgress.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 px-2 py-6 text-slate-900 sm:px-3 lg:px-4">
      <div className="w-full space-y-6">
        <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  to="/company/sales/agreements"
                  className="app-back-link"
                >
                  &larr; Back to Service Agreements
                </Link>
                <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-600">
                  {selectedCompanyName}
                </span>
              </div>
              <h1 className="mt-3 text-3xl font-bold text-slate-950">New Service Agreement</h1>
              <p className="mt-2 max-w-xl text-sm text-slate-600">
                Save a draft to keep it in Service Agreements. Sending is a separate step.
              </p>
            </div>
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  form="new-service-agreement"
                  disabled={!canSave || saveBusy}
                  className="inline-flex items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <FaSave aria-hidden="true" className="text-xs" />
                  {companyDraftSaved ? 'Draft Saved' : saving ? 'Saving Draft…' : 'Save Agreement Draft'}
                </button>
                {canReviewEmail && (
                  <button
                    type="button"
                    onClick={() => saveDraft({ reviewEmail: true })}
                    disabled={!canSave || saveBusy || missingEmailFields.length > 0}
                    className="rounded-md border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Save &amp; Review Email
                  </button>
                )}
              </div>
              {!companyDraftSaved && (
                <p className="max-w-sm text-sm text-slate-600">
                  {loading || !sourceContextLoaded ? 'Loading agreement details…' :
                    missingDraftFields.length > 0 ? `Required to save: ${missingDraftFields.join(', ')}.` :
                    canReviewEmail && missingEmailFields.length > 0 ? `Before sending, add ${missingEmailFields.join(' and ')}.` :
                    canReviewEmail ? 'Review Email opens the recipient confirmation.' : ''}
                </p>
              )}
              <p aria-live="polite" className="text-sm text-slate-600">
                {companyDraftSaved ? 'Saved in Service Agreements.' : localSaveStatus}
              </p>
            </div>
          </div>
        </section>

        <form id="new-service-agreement" noValidate onSubmit={(event) => {
          event.preventDefault();
          saveDraft();
        }}>
          <fieldset disabled={saving || companyDraftSaved} className="grid min-w-0 gap-6 lg:grid-cols-[360px_minmax(0,1fr)] xl:grid-cols-[380px_minmax(0,1fr)]">
          <main className="space-y-6 lg:order-2">
            <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-lg font-bold text-slate-950">Customer</h2>
              <div className="mt-4">
                <div>
                  <label htmlFor="customerId" className="block text-sm font-semibold text-slate-700">
                    Customer
                  </label>
                  <div className="mt-1">
                    <Select
                      inputId="customerId"
                      value={selectedCustomerOption}
                      onChange={(option) => handleCustomerChange(option?.value || '')}
                      options={customerOptions}
                      isClearable
                      isLoading={loading}
                      placeholder={loading ? 'Loading customers...' : 'Search customer by name, email, phone, or address'}
                      noOptionsMessage={() => 'No customers found'}
                      formatOptionLabel={formatCustomerOption}
                      filterOption={(option, inputValue) => (
                        option.data.searchText.toLowerCase().includes(inputValue.toLowerCase())
                      )}
                      theme={selectTheme}
                      styles={selectStyles}
                    />
                  </div>
                  {selectedCustomerOption && (
                    <p className="mt-2 text-xs text-slate-500">
                      {[selectedCustomerOption.email, selectedCustomerOption.phone, selectedCustomerOption.address]
                        .filter(Boolean)
                        .join(' | ')}
                    </p>
                  )}
                </div>
              </div>

              <div className="mt-5">
                <p className="block text-sm font-semibold text-slate-700">Service Locations</p>
                <div className="mt-2 grid gap-2">
                  {!form.customerId ? (
                    <div className="rounded-md border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-500">
                      Select a customer first.
                    </div>
                  ) : customerLocations.length === 0 ? (
                    <div className="rounded-md border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-500">
                      No service locations found for this customer.
                    </div>
                  ) : (
                    customerLocations.map((location) => (
                      <label
                        key={location.id}
                        className="flex items-start gap-3 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm transition hover:border-blue-200 hover:bg-blue-50"
                      >
                        <input
                          type="checkbox"
                          checked={form.serviceLocationIds.includes(location.id)}
                          onChange={() => toggleServiceLocation(location.id)}
                          className="mt-1"
                        />
                        <span>
                          <span className="block font-semibold text-slate-900">{location.nickName || 'Service Location'}</span>
                          <span className="block text-slate-500">{locationLabel(location)}</span>
                        </span>
                      </label>
                    ))
                  )}
                </div>
              </div>
            </section>

            <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-lg font-bold text-slate-950">Agreement Details</h2>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label htmlFor="termsTemplateId" className="block text-sm font-semibold text-slate-700">
                    Service Agreement Template
                  </label>
                  <select
                    id="termsTemplateId"
                    value={form.termsTemplateId}
                    onChange={(event) => applyTermsTemplateToForm(event.target.value)}
                    disabled={loadingTermsTemplates || applyingTermsTemplate || termsLoading}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100 disabled:cursor-not-allowed disabled:bg-slate-100"
                  >
                    <option value="">
                      {loadingTermsTemplates ? 'Loading templates...' : 'No template selected'}
                    </option>
                    {termsTemplates.map((template) => (
                      <option key={template.id} value={template.id}>{template.name}</option>
                    ))}
                  </select>
                  <div className="mt-2 flex flex-wrap gap-3">
                    {can('882') && <button type="button" onClick={() => openTemplateEditor()} disabled={!recentlySelectedCompany || applyingTermsTemplate || termsLoading} className="text-sm font-semibold text-blue-700 hover:text-blue-800 disabled:opacity-50">Create Template</button>}
                    {can('884') && <button type="button" onClick={() => openTemplateEditor(selectedTemplate)} disabled={!selectedTemplate || applyingTermsTemplate || termsLoading} className="text-sm font-semibold text-blue-700 hover:text-blue-800 disabled:opacity-50">Edit Template</button>}
                  </div>
                  {applyingTermsTemplate && (
                    <p className="mt-2 text-sm text-slate-500">Applying template terms...</p>
                  )}
                  {form.termsTemplateId && selectedTemplate?.description && (
                    <p className="mt-2 text-xs text-slate-500">{selectedTemplate.description}</p>
                  )}
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="title" className="block text-sm font-semibold text-slate-700">
                    Title
                  </label>
                  <input
                    id="title"
                    type="text"
                    value={form.title}
                    onChange={(event) => handleFieldChange('title', event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                    placeholder="Monthly Residential Pool Service"
                  />
                </div>

                <div>
                  <label htmlFor="email" className="block text-sm font-semibold text-slate-700">
                    Customer Email
                    <span className="ml-1 font-normal text-slate-500">(optional until send)</span>
                  </label>
                  <input
                    id="email"
                    type="email"
                    value={form.email}
                    onChange={(event) => handleFieldChange('email', event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                    placeholder="customer@example.com"
                  />
                </div>

                <div>
                  <span className="block text-sm font-semibold text-slate-700">Status After Save</span>
                  <div className="mt-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-900">
                    Draft
                  </div>
                </div>

                <div>
                  <label htmlFor="startDate" className="block text-sm font-semibold text-slate-700">
                    Start Date
                  </label>
                  <input
                    id="startDate"
                    type="date"
                    value={form.startDate}
                    onChange={(event) => handleFieldChange('startDate', event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  />
                </div>

                <div>
                  <label htmlFor="expiresAt" className="block text-sm font-semibold text-slate-700">
                    Review By
                  </label>
                  <input
                    id="expiresAt"
                    type="date"
                    value={form.expiresAt}
                    onChange={(event) => handleFieldChange('expiresAt', event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="description" className="block text-sm font-semibold text-slate-700">
                    Description
                  </label>
                  <textarea
                    id="description"
                    value={form.description}
                    onChange={(event) => handleFieldChange('description', event.target.value)}
                    rows={3}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                    placeholder="Short customer-facing summary"
                  />
                </div>
              </div>
            </section>

            <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-lg font-bold text-slate-950">Service</h2>
              <div className="mt-3 grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="serviceCadence" className="block text-sm font-semibold text-slate-700">
                    Service Frequency
                  </label>
                  <select
                    id="serviceCadence"
                    value={form.serviceCadence}
                    onChange={(event) => handleFieldChange('serviceCadence', event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  >
                    {serviceFrequencyOptions.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="serviceCadenceCount" className="block text-sm font-semibold text-slate-700">
                    Service Count
                  </label>
                  <input
                    id="serviceCadenceCount"
                    type="number"
                    min="1"
                    value={form.serviceCadenceCount}
                    onChange={(event) => handleFieldChange('serviceCadenceCount', event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  />
                </div>
              </div>
            </section>

            <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="text-lg font-bold text-slate-950">Services & Products</h2>
                  <p className="mt-1 text-sm text-slate-500">
                    Customer-facing pricing rows for this service agreement.
                  </p>
                </div>
                {canCreateCatalogItem && <button
                  type="button"
                  onClick={() => setCatalogEditor({ item: null })}
                  disabled={!recentlySelectedCompany}
                  className="text-sm font-semibold text-blue-700 hover:text-blue-800 disabled:opacity-50"
                >
                  Create Catalog Item
                </button>}
              </div>

              <div className="mt-4 space-y-3">
                {lineItems.map((item) => {
                  const quantity = Number(item.quantity) || 0;
                  const itemTotal = lineItemUnitAmountCents(item) * quantity;

                  return (
                    <div key={item.id} className="rounded-md border border-slate-200 bg-slate-50 p-3">
                      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_100px_130px_130px_auto]">
                        <input
                          value={item.name}
                          onChange={(event) => updateLineItem(item.id, 'name', event.target.value)}
                          placeholder="Item name"
                          className="rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                        />
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={item.quantity}
                          onChange={(event) => updateLineItem(item.id, 'quantity', event.target.value)}
                          className="rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                          aria-label={`Quantity for ${item.name || 'line item'}`}
                        />
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={item.unitAmount}
                          onChange={(event) => updateLineItem(item.id, 'unitAmount', event.target.value)}
                          className="rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                          aria-label={`Unit amount for ${item.name || 'line item'}`}
                        />
                        <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-900">
                          {formatCurrency(itemTotal)}
                        </div>
                        <button
                          type="button"
                          onClick={() => removeLineItem(item.id)}
                          className="rounded-md border border-rose-200 bg-white px-3 py-2 text-sm font-semibold text-rose-700 transition hover:bg-rose-50"
                        >
                          Remove
                        </button>
                      </div>
                      <textarea
                        value={item.description}
                        onChange={(event) => updateLineItem(item.id, 'description', event.target.value)}
                        placeholder="Description"
                        rows={2}
                        className="mt-3 min-h-[72px] w-full resize-y rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                      />
                    </div>
                  );
                })}

                {lineItems.length === 0 && (
                  <div className="rounded-md border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-500">
                    Add pricing from the Service Catalog or create a one-off manual row.
                  </div>
                )}
              </div>

              <div className="mt-4 rounded-md border border-slate-200 bg-white p-3">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-slate-950">Add Line Item</h3>
                    <p className="mt-1 text-sm text-slate-500">
                      Add pricing from the Service Catalog or create a one-off manual row.
                    </p>
                  </div>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <button
                      type="button"
                      onClick={() => setShowCatalogItemSelector((current) => !current)}
                      className="inline-flex items-center justify-center gap-2 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-700 transition hover:bg-blue-100"
                    >
                      <FaPlus className="text-xs" />
                      Add Catalog Item
                    </button>
                    <button
                      type="button"
                      onClick={addManualLineItem}
                      className="inline-flex items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                    >
                      <FaPlus className="text-xs" />
                      Add Manual Item
                    </button>
                  </div>
                </div>

                {showCatalogItemSelector && (
                  <div className="mt-3 grid gap-3 rounded-md border border-slate-200 bg-slate-50 p-3 sm:grid-cols-[minmax(0,1fr)_120px]">
                    <select
                      value={selectedCatalogItemId}
                      onChange={(event) => {
                        const nextItemId = event.target.value;
                        const nextItem = catalogItems.find((item) => item.id === nextItemId);
                        setSelectedCatalogItemId(nextItemId);
                        setSelectedCatalogQuantity(String(nextItem?.defaultQuantity || 1));
                      }}
                      className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                      aria-label="Select sales catalog item"
                    >
                      <option value="">{catalogItems.length ? 'Select catalog item' : 'No catalog items yet'}</option>
                      {catalogItems.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name} - {formatCurrency(item.unitAmountCents)} - {labelize(item.billingBehavior)}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={selectedCatalogQuantity}
                      onChange={(event) => setSelectedCatalogQuantity(event.target.value)}
                      className="rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                      aria-label="Catalog item quantity"
                    />
                    <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
                    {canEditCatalogItem && <button
                      type="button"
                      onClick={() => setCatalogEditor({ item: selectedCatalogItem })}
                      disabled={!selectedCatalogItem}
                      className="inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      Edit Selected Catalog Item
                    </button>}
                    <button
                      type="button"
                      onClick={() => addCatalogLineItem()}
                      disabled={!selectedCatalogItem}
                      className="inline-flex items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <FaPlus className="text-xs" />
                      Add Selected
                    </button>
                    </div>
                  </div>
                )}
              </div>
            </section>

            <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-lg font-bold text-slate-950">Billing</h2>
              <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label htmlFor="billingFrequency" className="block text-sm font-semibold text-slate-700">
                    Billing Frequency
                  </label>
                  <select
                    id="billingFrequency"
                    value={form.billingFrequency}
                    onChange={(event) => handleFieldChange('billingFrequency', event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  >
                    {billingFrequencyOptions.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="billingFrequencyCount" className="block text-sm font-semibold text-slate-700">
                    Billing Count
                  </label>
                  <input
                    id="billingFrequencyCount"
                    type="number"
                    min="1"
                    value={form.billingFrequencyCount}
                    onChange={(event) => handleFieldChange('billingFrequencyCount', event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  />
                </div>

                <div>
                  <label htmlFor="rateType" className="block text-sm font-semibold text-slate-700">
                    Rate Type
                  </label>
                  <select
                    id="rateType"
                    value={form.rateType}
                    onChange={(event) => handleFieldChange('rateType', event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  >
                    {rateTypeOptions.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="paymentTerms" className="block text-sm font-semibold text-slate-700">
                    Payment Terms
                  </label>
                  <select
                    id="paymentTerms"
                    value={form.paymentTerms}
                    onChange={(event) => handleFieldChange('paymentTerms', event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  >
                    {paymentTermsOptions.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="invoiceDeliveryMethod" className="block text-sm font-semibold text-slate-700">
                    Invoice Delivery
                  </label>
                  <select
                    id="invoiceDeliveryMethod"
                    value={form.invoiceDeliveryMethod}
                    onChange={(event) => handleFieldChange('invoiceDeliveryMethod', event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  >
                    {Object.values(SalesInvoiceDeliveryMethod).map((method) => (
                      <option key={method} value={method}>{labelize(method)}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="firstInvoiceSendAt" className="block text-sm font-semibold text-slate-700">
                    First Invoice Send
                  </label>
                  <input
                    id="firstInvoiceSendAt"
                    disabled={usesServiceOnboarding}
                    type="date"
                    value={form.firstInvoiceSendAt}
                    onChange={(event) => handleFieldChange('firstInvoiceSendAt', event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  />
                </div>

                <label className="flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-700 lg:self-end">
                  <input
                    type="checkbox"
                    disabled={usesServiceOnboarding}
                    checked={form.manualBillingAutoSendEnabled}
                    onChange={(event) => handleFieldChange('manualBillingAutoSendEnabled', event.target.checked)}
                  />
                  Email invoices automatically
                </label>
              </div>

              {usesServiceOnboarding && <p className="mt-4 rounded-md bg-blue-50 p-3 text-sm text-blue-900">Monthly billing starts when service signup and payment setup are complete. The full monthly price is paid in advance on the same calendar day, using month-end in shorter months. Office invoice arrangements and optional proration are reviewed on the saved agreement.</p>}
              <div className="mt-4 rounded-md border border-slate-200 bg-slate-50 p-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <h3 className="text-sm font-bold text-slate-950">Chemical Billing</h3>
                  <Link
                    to="/company/readingsAndDosages"
                    className="text-sm font-semibold text-blue-700 hover:text-blue-800"
                  >
                    Manage Dosages
                  </Link>
                </div>

                <div className="mt-3 grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="chemicalBillingMode" className="block text-sm font-semibold text-slate-700">
                      Billing Treatment
                    </label>
                    <select
                      id="chemicalBillingMode"
                      value={form.chemicalBillingMode}
                      onChange={(event) => updateChemicalBillingMode(event.target.value)}
                      className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                    >
                      {chemicalBillingModeOptions.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="chemicalBillingNotes" className="block text-sm font-semibold text-slate-700">
                      Chemical Billing Notes
                    </label>
                    <input
                      id="chemicalBillingNotes"
                      type="text"
                      value={form.chemicalBillingNotes}
                      onChange={(event) => handleFieldChange('chemicalBillingNotes', event.target.value)}
                      className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                      placeholder="tabs supplied by customer, phosphate billed separately"
                    />
                  </div>
                </div>

                <div className="mt-3">
                  {form.chemicalBillingMode === SalesAgreementChemicalBillingMode.includedAll && (
                    <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
                      All dosage templates are included in service. No chemical selections are needed.
                    </div>
                  )}

                  {form.chemicalBillingMode === SalesAgreementChemicalBillingMode.billAllSeparately && (
                    <div className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-800">
                      All dosage templates are billed separately. No chemical selections are needed.
                    </div>
                  )}

                  {form.chemicalBillingMode === SalesAgreementChemicalBillingMode.mixed && (
                    <div className="grid gap-3 lg:grid-cols-2">
                      <div className="rounded-md border border-slate-200 bg-white p-3">
                        <label htmlFor="chemicalBillingMixedSelectionMode" className="block text-sm font-semibold text-slate-700">
                          Mixed Billing Selection
                        </label>
                        <select
                          id="chemicalBillingMixedSelectionMode"
                          value={form.chemicalBillingMixedSelectionMode}
                          onChange={(event) => updateChemicalBillingMixedSelectionMode(event.target.value)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                        >
                          {mixedChemicalBillingSelectionOptions.map((option) => (
                            <option key={option.value} value={option.value}>{option.label}</option>
                          ))}
                        </select>
                      </div>

                      {form.chemicalBillingMixedSelectionMode === ChemicalBillingMixedSelectionMode.included ? (
                        <ChemicalDosagePicker
                          id="includedChemicalIds"
                          label="Included Dosages"
                          selectedIds={form.includedChemicalIds}
                          dosageTemplates={dosageTemplates}
                          loading={loadingDosageTemplates}
                          onChange={(nextIds) => handleFieldChange('includedChemicalIds', nextIds)}
                        />
                      ) : (
                        <ChemicalDosagePicker
                          id="separatelyBilledChemicalIds"
                          label="Excluded / Separately Billed Dosages"
                          selectedIds={form.separatelyBilledChemicalIds}
                          dosageTemplates={dosageTemplates}
                          loading={loadingDosageTemplates}
                          onChange={(nextIds) => handleFieldChange('separatelyBilledChemicalIds', nextIds)}
                        />
                      )}
                    </div>
                  )}
                  {form.chemicalBillingMode !== SalesAgreementChemicalBillingMode.includedAll && (
                    <div className="mt-3">
                      <ChemicalDosagePicker
                        id="customerPurchasedChemicalIds"
                        label="Customer-Supplied Dosages"
                        selectedIds={form.customerPurchasedChemicalIds}
                        dosageTemplates={dosageTemplates}
                        loading={loadingDosageTemplates}
                        onChange={(nextIds) => handleFieldChange('customerPurchasedChemicalIds', nextIds)}
                      />
                    </div>
                  )}
                </div>
              </div>
            </section>

            <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-bold text-slate-950">Terms</h2>
                    <FaFileSignature className="text-slate-400" />
                  </div>
                  <p className="mt-1 text-sm text-slate-500">
                    Add or adjust agreement-specific terms before saving the draft.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {can('884') && <button type="button" onClick={() => openTemplateEditor(selectedTemplate)} disabled={!selectedTemplate || termsLoading || applyingTermsTemplate} className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Edit Template Terms</button>}
                  {can('882') && <button type="button" onClick={() => openTemplateEditor(null, { ...form, ...termsTemplateDefaultsFromAgreementDraft(form) })} disabled={!recentlySelectedCompany || termsLoading || applyingTermsTemplate} className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Save Terms as Template</button>}
                </div>
              </div>

              <div className="mt-4">
                <label htmlFor="agreementTermsContent" className="block text-sm font-semibold text-slate-700">
                  Template Default Content
                </label>
                <textarea
                  id="agreementTermsContent"
                  value={form.terms}
                  onChange={(event) => handleFieldChange('terms', event.target.value)}
                  rows={4}
                  className="mt-1 min-h-[120px] w-full resize-y rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  placeholder="Default agreement terms content"
                />
              </div>

              <div className="mt-4 flex items-center justify-between gap-3">
                <h3 className="text-sm font-bold text-slate-950">Terms Lines</h3>
                <button
                  type="button"
                  onClick={addTermLine}
                  className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                >
                  <FaPlus className="text-xs" />
                  Add Line
                </button>
              </div>

              <div className="mt-3 space-y-3">
                {termsLoading ? (
                  <div className="rounded-md border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-500">
                    Loading template term lines...
                  </div>
                ) : (
                  (form.termsList || []).map((term, index) => (
                    <div key={term.id} className="grid gap-3 rounded-md border border-slate-200 bg-slate-50 p-3 sm:grid-cols-[2rem_minmax(0,1fr)_auto]">
                      <div className="flex h-9 w-9 items-center justify-center rounded-md border border-slate-200 bg-white text-sm font-bold text-slate-500">
                        {index + 1}
                      </div>
                      <textarea
                        value={term.description}
                        aria-label={`Agreement term ${index + 1}`}
                        onChange={(event) => updateTermLine(term.id, event.target.value)}
                        rows={2}
                        placeholder="Agreement term line"
                        className="min-h-[72px] w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                      />
                      <button
                        type="button"
                        onClick={() => removeTermLine(term.id)}
                        className="inline-flex h-9 items-center justify-center rounded-md border border-rose-200 bg-white px-3 text-sm font-semibold text-rose-700 transition hover:bg-rose-50"
                      >
                        Remove
                      </button>
                    </div>
                  ))
                )}

                {!termsLoading && (!form.termsList || form.termsList.length === 0) && (
                  <div className="rounded-md border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-500">
                    Select a template or add agreement-specific terms lines.
                  </div>
                )}
              </div>
            </section>
          </main>

          <aside className="space-y-6 lg:order-1">
            <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-lg font-bold text-slate-950">Draft Summary</h2>
              <dl className="mt-4 space-y-3 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-500">Customer</dt>
                  <dd className="font-semibold text-slate-900">{selectedCustomer ? customerDisplayName(selectedCustomer) : 'Not selected'}</dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-500">Locations</dt>
                  <dd className="font-semibold text-slate-900">{form.serviceLocationIds.length}</dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-500">Services & Products</dt>
                  <dd className="font-semibold text-slate-900">{saveReadyLineItems.length}</dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-500">Service Frequency</dt>
                  <dd className="font-semibold text-slate-900">{formatServiceFrequency(form)}</dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-500">Billing Frequency</dt>
                  <dd className="font-semibold text-slate-900">{formatBillingFrequency(form)}</dd>
                </div>
                <div className="flex items-center justify-between gap-3 border-t border-slate-200 pt-3">
                  <dt className="text-slate-500">Subtotal</dt>
                  <dd className="font-semibold text-slate-900">{formatCurrency(subtotalAmountCents)}</dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-slate-500">Tax</dt>
                  <dd className="font-semibold text-slate-900">{formatCurrency(taxAmountCents)}</dd>
                </div>
                <div className="flex items-center justify-between gap-3 text-base">
                  <dt className="font-semibold text-slate-700">Total</dt>
                  <dd className="font-bold text-slate-950">{formatCurrency(totalAmountCents)}</dd>
                </div>
              </dl>

            </section>
          </aside>
          </fieldset>
        </form>
        {templateEditor && <TermsTemplateEditorDialog
          key={`${recentlySelectedCompany}-${templateEditor.template?.id || 'new'}`}
          companyId={recentlySelectedCompany}
          template={templateEditor.template}
          initialDraft={templateEditor.initialDraft}
          dosageTemplates={dosageTemplates}
          loadingDosages={loadingDosageTemplates}
          onSaved={handleTemplateSaved}
          onClose={closeTemplateEditor}
        />}
        {catalogEditor && <SalesCatalogItems
          key={`${recentlySelectedCompany}-${catalogEditor.item?.id || 'new'}`}
          editorOnly
          editorItem={catalogEditor.item}
          onSaved={handleCatalogSaved}
          onClose={() => setCatalogEditor(null)}
        />}
      </div>
    </div>
  );
};

export default CreateSalesAgreement;
