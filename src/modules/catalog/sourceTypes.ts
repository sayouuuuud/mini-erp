export type ProviderId = "bulkepin" | "epinby" | "g2bulk" | "reloadly" | "custom";

export type ProviderPreset = {
  id: ProviderId;
  label: string;
  badge: string;
  subtitle: string;
  defaultEndpoint: string;
  sandboxEndpoint?: string;
  authType: "bearer" | "header" | "query" | "oauth2" | "none";
  headerName: string;
  currency: string;
  recommendedIntervalSeconds: number;
};

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "bulkepin",
    label: "Bulkepin",
    badge: "ألعاب وبطاقات",
    subtitle: "شحن ألعاب، بطاقات هدايا ومفاتيح — يحتاج مفتاح API فقط.",
    defaultEndpoint: "https://bulkepin.com/api/public/v1",
    authType: "bearer",
    headerName: "",
    currency: "USD",
    recommendedIntervalSeconds: 300,
  },
  {
    id: "epinby",
    label: "Epinby",
    badge: "منتجات رقمية",
    subtitle: "كتالوج منتجات Epinby — يحتاج مفتاح X-API-KEY فقط.",
    defaultEndpoint: "https://epinby.com/api/v1/products",
    authType: "header",
    headerName: "X-API-KEY",
    currency: "USD",
    recommendedIntervalSeconds: 300,
  },
  {
    id: "g2bulk",
    label: "G2Bulk",
    badge: "شحن مباشر وبطاقات",
    subtitle: "أكثر من 230 لعبة شحن مباشر وبطاقات هدايا بصورها — يحتاج مفتاح X-API-Key فقط.",
    defaultEndpoint: "https://api.g2bulk.com",
    authType: "header",
    headerName: "X-API-Key",
    currency: "USD",
    recommendedIntervalSeconds: 300,
  },
  {
    id: "reloadly",
    label: "Reloadly",
    badge: "بطاقات عالمية",
    subtitle: "بطاقات هدايا عالمية (إنتاج أو تجريبي) — Client ID و Secret.",
    defaultEndpoint: "https://giftcards.reloadly.com",
    sandboxEndpoint: "https://giftcards-sandbox.reloadly.com",
    authType: "oauth2",
    headerName: "",
    currency: "USD",
    recommendedIntervalSeconds: 900,
  },
  {
    id: "custom",
    label: "منصة مخصصة",
    badge: "تعرّف تلقائي ذكي",
    subtitle:
      "أي رابط GET JSON مخصص — يتعرّف تلقائيًا على أسماء الحقول (اللعبة، السعر، الصورة، الوصف).",
    defaultEndpoint: "",
    authType: "bearer",
    headerName: "X-API-Key",
    currency: "USD",
    recommendedIntervalSeconds: 300,
  },
];

export const BULKEPIN_SECTION_NAMES: Record<string, string> = {
  all: "الكل",
  topups: "شحن الألعاب",
  giftcards: "البطاقات والقسائم",
  gamekeys: "مفاتيح الألعاب",
  manual: "خدمات",
  "steam-gift": "هدايا Steam",
};

export type SourceMapping = {
  items: string;
  id: string;
  name: string;
  price: string;
  description: string;
  image: string;
  stock: string;
  game: string;
  variant: string;
  region: string;
  serviceType: string;
  available: string;
};

export type SourcePagination = {
  mode: string;
  parameter: string;
  sizeParameter: string;
  pageSize: number;
  start: number;
  maxPages: number;
  delayMs: number;
};

export type CatalogRelation = {
  role: "game" | "section"; via?: "game"; parentItems: string; parentId: string;
  foreignKey: string; name: string; image?: string; description?: string;
};
export type SourceDraft = {
  relations?: CatalogRelation[];
  catalogEndpoint?: string;
  docsUrl?: string;
  gamesEndpoint?: string;
  detailQueryParam?: string;
  id: string;
  provider: ProviderId;
  name: string;
  endpoint: string;
  authType: string;
  headerName: string;
  queryParam?: string;
  apiKey: string;
  clientId: string;
  clientSecret: string;
  reloadlyEnv: "production" | "sandbox";
  currency: string;
  autoDetect: boolean;
  syncEnabled: boolean;
  intervalSeconds: number;
  selectedIds: string[] | null;
  pagination: SourcePagination;
  mapping: SourceMapping;
};

export type SavedSource = Omit<
  SourceDraft,
  "apiKey" | "clientId" | "clientSecret" | "reloadlyEnv"
> & {
  hasKey: boolean;
  updatedAt: string;
  discovery?: { previous?: { mapping?: SourceMapping } };
};

export type SourceStatus = {
  source_id: string;
  sourceName: string;
  provider?: ProviderId;
  syncEnabled: boolean;
  syncing?: boolean;
  offerCount?: number;
  lastRun?: {
    requests: number; read: number; selected: number; excluded: number; coverCount?: number;
    durationMs: number; outcome: "success" | "partial" | "failed";
    failedParents?: Array<{ id: string; name: string; reason: string }>;
    excludedReasons?: Record<string, number>;
    providerRetryUntil?: number;
  };
  attempted_at: number | null;
  succeeded_at: number | null;
  error: string | null;
  retry_at: number | null;
};

export type PreviewProduct = {
  externalId: string;
  parentExternalId?: string;
  name: string;
  price: number;
  currency: string;
  game?: string;
  categoryName?: string;
  gameImage?: string;
  sectionImage?: string;
  gameDescription?: string;
  platform?: string;
  deliveryType?: string;
  duration?: string;
  plan?: string;
  variant?: string;
  region?: string;
  serviceType?: string;
  description?: string;
  image?: string;
  stock?: number;
  available?: boolean;
  fetchedAt?: string;
};

export type BrowseState = {
  kind: string;
  kinds: string[];
  categories: { id: string; name: string; image?: string; offerCount?: number; sectionCount?: number; serviceType?: string }[];
  category: string;
  offset: number;
  nextOffset: number | null;
  search: string;
  total?: number;
  offerOffset: number;
  offerTotal: number;
};

export type SourceFocusField = keyof SourceMapping | "catalogEndpoint" | "docsUrl";

export type DiscoveryLog = {
  timestamp: string;
  step: string;
  endpoint: string;
  status?: number;
  outcome: string;
  resolution?: string;
  message: string;
};

export type DocsDiscovery = {
  revision: string;
  settings: Partial<SourceDraft>;
  products: PreviewProduct[];
  logs: DiscoveryLog[];
  aiSummary?: string;
  alternatives?: {
    label: string;
    gamesEndpoint: string;
    catalogEndpoint: string;
    detailQueryParam: string;
  }[];
};

export type DiscoveredField = {
  path: string;
  sample: string;
};

export type DiscoveredContainer = {
  path: string;
  rowCount: number;
  hasCore: boolean;
};

export type SupplierReview = {
  examples: { reason: string; name?: string; game?: string; image?: string; price?: number; currency?: string }[];
};

export const SUPPLIER_REVIEW_REASONS: Record<string, string> = {
  invalid_row: "صيغة سجل غير مدعومة",
  parent_summary: "أسعار الباقات غير متاحة مباشرة — افتح رابط التفاصيل",
  invalid_cost: "لا يوجد سعر شراء صالح، راجع حقل التكلفة",
  missing_name: "اسم الباقة ناقص، راجع حقل الاسم",
  missing_id: "المعرّف ناقص، راجع حقل المعرّف",
  ambiguous: "حالة غامضة تحتاج مراجعة ربط اللعبة أو السعر",
};
export type PreviewResponse = {
  review?: SupplierReview;
  count: number;
  products: PreviewProduct[];
  mapping?: SourceMapping;
  skippedCount?: number;
  availableFields?: DiscoveredField[];
  availableContainers?: DiscoveredContainer[];
  sampled?: boolean;
  adapter?: string;
  browse?: BrowseState;
  total?: number;
  page?: { position: number; previous: number | null; next: number | null };
  needsPagination?: boolean;
  gameCount?: number;
  nextPageToken?: string;
  pagePosition?: number;
};

export type ErpTreeGame = {
  id: string;
  name: string;
  sections: { id: string; name: string }[];
};

export function detectProviderFromUrl(endpoint: string): ProviderId {
  try {
    const host = new URL(endpoint).hostname.toLowerCase();
    if (host === "bulkepin.com") return "bulkepin";
    if (host === "epinby.com" || host === "www.epinby.com") return "epinby";
    if (host === "api.g2bulk.com") return "g2bulk";
    if (
      host === "giftcards.reloadly.com" ||
      host === "giftcards-sandbox.reloadly.com"
    )
      return "reloadly";
  } catch {
    /* ignore */
  }
  return "custom";
}

export function createEmptyDraft(provider: ProviderId = "bulkepin"): SourceDraft {
  const preset =
    PROVIDER_PRESETS.find((item) => item.id === provider) ||
    PROVIDER_PRESETS[0];
  return {
    id: "",
    provider: preset.id,
    name: preset.id === "custom" ? "" : preset.label,
    endpoint: preset.defaultEndpoint,
    authType: preset.authType,
    headerName: preset.headerName || "X-API-Key",
    queryParam: "api_key",
    apiKey: "",
    clientId: "",
    clientSecret: "",
    reloadlyEnv: "production",
    currency: preset.currency,
    autoDetect: true,
    syncEnabled: false,
    intervalSeconds: preset.recommendedIntervalSeconds || 300,
    selectedIds: null,
    pagination: {
      mode: "none",
      parameter: "page",
      sizeParameter: "limit",
      pageSize: 100,
      start: 1,
      maxPages: 5000,
      delayMs: 1500,
    },
    mapping: {
      items: "items",
      id: "id",
      name: "name",
      price: "price",
      description: "",
      image: "",
      stock: "",
      game: "",
      variant: "",
      region: "",
      serviceType: "",
      available: "",
    },
  };
}
