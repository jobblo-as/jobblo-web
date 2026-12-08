import apiClient from '../api/client';

export interface CreateJobImage {
  uri: string;
  name: string;
  type: string;
}

export interface ChecklistItem {
  id: string;
  text: string;
}

export type PaymentType = 'Fastpris' | 'Timepris' | 'Anbud';
export type DurationUnit = 'minutes' | 'hours' | 'days';

export interface CreateJobFormValues {
  title: string;
  description: string;
  categories: string[];
  tags: string[];
  equipment: 'utstyrfri' | 'delvis utstyr' | 'trengs utstyr';
  /** "Ny annonse" choice; '' until the user has picked. */
  customerType: '' | 'private' | 'business';
  maxApplicants: string;
  urgent: boolean;
  /** "Betal trygt med SafePay": on by default; the final choice is made when hiring. */
  safePayPreferred: boolean;
  address: string;
  /** 4-digit postnummer; '' when unknown. */
  postalCode: string;
  city: string;
  countyCode: string;
  municipalityCode: string;
  areaCode: string;
  coordinates: [number, number];
  fromDate: string;
  toDate: string;
  durationValue: string;
  durationUnit: DurationUnit;
  paymentType: PaymentType;
  price: string;
  hourlyRate: string;
  contactPhone: string;
  contactEmail: string;
  checklist: ChecklistItem[];
  /** Hast already paid ("Betal 39 kr" before publishing): the server checks it and marks the job. */
  urgentPurchaseId?: string;
  /** The AI's pricing job type ("Pusse opp trapp"): real prices are grouped by it. */
  jobType?: string;
  /** The weekend rate was added on the place step (so it is offered once). Not sent. */
  weekendRateAdded?: boolean;
}

/** A blank job (new job in both the post-job flow and the old form). */
export function emptyJobValues(): CreateJobFormValues {
  return {
    title: '',
    description: '',
    categories: [],
    tags: [],
    equipment: 'utstyrfri',
    customerType: '',
    maxApplicants: '0',
    urgent: false,
    safePayPreferred: true,
    address: '',
    postalCode: '',
    city: '',
    countyCode: '',
    municipalityCode: '',
    areaCode: '',
    coordinates: [0, 0],
    fromDate: '',
    toDate: '',
    durationValue: '',
    durationUnit: 'hours',
    paymentType: 'Fastpris',
    price: '',
    hourlyRate: '',
    contactPhone: '',
    contactEmail: '',
    checklist: [],
  };
}

export interface CreateServiceResponse {
  _id: string;
  title: string;
  status: string;
  /** True when a paid Hast was applied (the server checks urgentPurchaseId). */
  urgent?: boolean;
}

type NativeFilePart = { uri: string; name: string; type: string };

export function buildJobFormData(
  values: CreateJobFormValues,
  images: CreateJobImage[],
  imagesToDelete: string[] = []
) {
  const formData = new FormData();
  const append = (name: string, value: string) => formData.append(name, value);
  const duration = Number(values.durationValue);
  const hourlyRate = Number(values.hourlyRate);
  const price =
    values.paymentType === 'Timepris'
      ? hourlyRate *
        (values.durationUnit === 'days'
          ? duration * 8
          : values.durationUnit === 'minutes'
            ? duration / 60
            : duration)
      : Number(values.price);

  append('title', values.title.trim());
  append('description', values.description.trim());
  append('price', String(price));
  // Only Timepris has an hourly rate; AI fill could leave one on a Fastpris job, which then
  // showed both "800 kr" and "400 kr/t".
  if (values.paymentType === 'Timepris' && values.hourlyRate.trim())
    append('hourlyRate', values.hourlyRate.trim());
  append('paymentType', values.paymentType);
  append('urgent', String(values.urgent));
  append('safePayPreferred', String(values.safePayPreferred !== false));
  if (values.urgentPurchaseId) append('urgentPurchaseId', values.urgentPurchaseId);
  if (values.jobType) append('jobType', values.jobType);
  append('maxApplicants', values.maxApplicants.trim() || '0');
  append('equipment', values.equipment);
  if (values.customerType) append('customerType', values.customerType);
  append('fromDate', values.fromDate);
  append('toDate', values.toDate);
  append('duration[value]', values.durationValue.trim());
  append('duration[unit]', values.durationUnit);
  append('location[address]', values.address.trim());
  if (values.postalCode.trim()) append('location[postalCode]', values.postalCode.trim());
  append('location[city]', values.city.trim());
  append('location[type]', 'Point');
  append('location[coordinates][0]', String(values.coordinates[1]));
  append('location[coordinates][1]', String(values.coordinates[0]));
  append('countyCode', values.countyCode);
  append('municipalityCode', values.municipalityCode);
  if (values.areaCode) append('areaCode', values.areaCode);
  values.categories.forEach((category) => append('categories', category));
  values.tags.filter(Boolean).forEach((tag) => append('tags', tag));
  if (values.contactPhone.trim()) append('contactPhone', values.contactPhone.trim());
  if (values.contactEmail.trim()) append('contactEmail', values.contactEmail.trim());
  append('checklist', JSON.stringify(values.checklist));

  images.forEach((image) => {
    const part: NativeFilePart = { uri: image.uri, name: image.name, type: image.type };
    (formData as FormData & { append(name: string, value: NativeFilePart): void }).append(
      'images',
      part
    );
  });
  imagesToDelete.forEach((imageUrl) => formData.append('imagesToDelete', imageUrl));

  return formData;
}

/**
 * Uploads end after UPLOAD_DEADLINE_MS whatever happens. The axios timeout alone did not:
 * on a phone it can wait on a stalled upload, and the save button stayed on "Lagrer…".
 */
export const UPLOAD_DEADLINE_MS = 120_000;
async function withUploadDeadline<T>(send: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPLOAD_DEADLINE_MS);
  try {
    return await send(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

const storedPhoto = (image: CreateJobImage) => /^https:\/\//i.test(image.uri);

/**
 * Publishing from "Dine utkast": photos already stored with the draft (https URLs) keep their
 * place by URL, new ones are `new:<n>` in upload order (backend imageLayout).
 */
export const draftImageOrder = (images: CreateJobImage[]) => {
  let added = 0;
  return images.map((image) => (storedPhoto(image) ? image.uri : `new:${added++}`));
};

/** `draftId`: published from "Dine utkast"; its stored photos are taken from the draft. */
export async function createJob(
  values: CreateJobFormValues,
  images: CreateJobImage[],
  draftId?: string | null
): Promise<CreateServiceResponse> {
  const formData = buildJobFormData(
    values,
    images.filter((image) => !storedPhoto(image))
  );
  if (draftId) {
    formData.append('imageOrder', JSON.stringify(draftImageOrder(images)));
    formData.append('draftId', draftId);
  }

  const response = await withUploadDeadline((signal) =>
    apiClient.post<CreateServiceResponse>('/services', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      // Image uploads outlast the 15 s default on mobile data; a timeout here made users
      // publish again while the first request had already succeeded.
      timeout: 90_000,
      signal,
    })
  );
  if (!response.data?._id) throw new Error('Oppdraget ble opprettet uten gyldig ID');
  return response.data;
}

/**
 * Hast (39 kr, backend services/urgentPurchase.js), paid BEFORE publishing, as on the web.
 * Stripe returns through the server's HTTPS bridge into the app (`jobblo://create-job`).
 */
export async function createUrgentPayment() {
  const { data } = await apiClient.post<{
    url?: string;
    sessionId?: string;
    alreadyPaid?: boolean;
    purchaseId?: string;
  }>('/stripe/create-urgent-payment', { platform: 'mobile' });
  return data;
}

/** `paid` only after Stripe confirmed it (webhook, or the server's own session read). */
export async function getUrgentStatus(sessionId: string) {
  const { data } = await apiClient.get<{
    status: 'pending' | 'paid' | 'consumed' | 'expired';
    purchaseId: string;
  }>(`/stripe/urgent-status/${sessionId}`);
  return data;
}

export async function updateJob(
  serviceId: string,
  values: CreateJobFormValues,
  images: CreateJobImage[],
  imagesToDelete: string[]
): Promise<CreateServiceResponse> {
  if (!serviceId.trim()) throw new Error('Mangler gyldig annonse-ID');
  const response = await withUploadDeadline((signal) =>
    apiClient.put<CreateServiceResponse>(
      `/services/${serviceId.trim()}`,
      buildJobFormData(values, images, imagesToDelete),
      {
        headers: { 'Content-Type': 'multipart/form-data' },
        // Image uploads outlast the 15 s default on mobile data; a timeout here made users
        // publish again while the first request had already succeeded.
        timeout: 90_000,
        signal,
      }
    )
  );
  return response.data;
}
