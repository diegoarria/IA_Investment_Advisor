// Nuvos Radar Mobile — prototipo "Institutional Luxury" (2026-12-30).
// Dataset 100% FICTICIO para el prototipo visual — "Nova Semiconductor
// Inc." (NOVA) no existe. Se usa un ticker inventado, nunca una empresa
// real, para que ninguna cifra de esta propuesta pueda leerse como un
// dato real de Micron, NVIDIA o cualquier otra compañía (la imagen de
// referencia usó Micron solo como dirección visual, no como fuente de
// datos). Forma exactamente el mismo shape real que consume la app
// (CompanyDiagnosticData + QualitativeContentDraft/LeadershipTeaserData/
// IndustryTeaserData) para que el prototipo renderice con componentes
// reales sin inventar ningún campo nuevo.
import type { CompanyDiagnosticData } from "../../../lib/types/companyDiagnostic";
import type { QualitativeContentDraft, LeadershipTeaserData, IndustryTeaserData } from "../../../lib/types/qualitativeContent";

export const LUX_FIXTURE_TICKER = "NOVA";
export const LUX_FIXTURE_NOTICE = "Prototipo de diseño — datos ficticios (Nova Semiconductor Inc. no existe)";

export const luxFixtureDiagnostic: CompanyDiagnosticData = {
  ticker: "NOVA",
  companyName: "Nova Semiconductor Inc.",
  sector: "Semiconductores",
  exchange: "NASDAQ",
  score: 91,
  scoreLabel: "Negocio de alta calidad",
  pillarScores: { quality: 95, trust: 88, value: 93, simplicity: 82 },
  badges: ["Líder de categoría", "Flujo de caja sólido", "Baja deuda neta"],
  oneLinerPitch: "Diseña y fabrica memoria avanzada para centros de datos e inteligencia artificial.",
  investmentThesis:
    "Nova opera en un oligopolio de tres fabricantes con barreras de entrada muy altas (capital, patentes, curva de aprendizaje de manufactura). La demanda estructural de memoria para IA generativa está reacelerando el ciclo de precios tras dos años de sobreoferta. El balance se fortaleció de forma importante en los últimos ocho trimestres, lo que le da margen para invertir en la próxima generación de tecnología sin diluir a los accionistas.",
  revenueBreakdown: [
    { category: "Centros de datos", percentage: 52 },
    { category: "Cómputo personal", percentage: 18 },
    { category: "Móvil", percentage: 14 },
    { category: "Automotriz e industrial", percentage: 7 },
    { category: "Otros", percentage: 9 },
  ],
  moatPoints: [
    "Escala de manufactura que toma años y miles de millones de dólares en replicar.",
    "Contratos de suministro de largo plazo con los principales fabricantes de servidores de IA.",
  ],
  competitorComparison: null,
  sectorComparison: {
    sector: "Semiconductores",
    peerCount: 14,
    peerTickers: ["RIVL", "MCHP2", "SKHX2"],
    rows: [
      { metricName: "Margen bruto", companyValue: "41%", sectorValue: "33%", delta: "up", deltaLabel: "+8 pts vs. sector" },
      { metricName: "Deuda neta / EBITDA", companyValue: "0.4x", sectorValue: "1.1x", delta: "up", deltaLabel: "Menos apalancada" },
    ],
    insight: "Nova opera con mejores márgenes y menos deuda que el sector, consistente con su posición de escala.",
  },
  financialHealth: {
    longTermDebt: "$2,100M",
    netCash: "$3,400M",
    roic: "22%",
    operatingMargin: "34%",
    netMargin: "27%",
    operatingCashFlow: "$9,800M",
  },
  financialTrends: {
    years: ["2022", "2023", "2024", "2025"],
    revenue: [28100, 21900, 31400, 37400],
    netIncome: [6700, -1200, 5900, 9100],
    operatingMargin: [31, -4, 24, 34],
    netMargin: [24, -5, 19, 27],
    operatingCashFlow: [11200, 4300, 7900, 9800],
    capex: [-10800, -8100, -7400, -8600],
    fcfReported: [400, -3800, 500, 1200],
    fcfNormalized: [2100, -1600, 2800, 4300],
    totalDebt: 2100,
    netCash: 3400,
    _earningsPeriodAsOf: "T4 FY2026 (ficticio)",
  },
  roicAdjustedForBuybacks: false,
  valuation: {
    conservative: 1125.80,
    baseFairValue: 1505.20,
    optimistic: 1685.93,
    currentPrice: 712.07,
    currentPriceChange: -0.31,
    currentPriceChangePercent: -0.04,
    marginOfSafetyPercent: 52.7,
    upsidePotentialPercent: 111.4,
    validationStatus: "valid",
    reviewReason: null,
    peCurrent: 11.2,
    peHistoricalAvg: 16.8,
    evFcf: null,
    fcfAssumptions: {
      fcf_reported: 1200,
      fcf_normalized: 4300,
      fcf_used: 4300,
      capex_pct_revenue: 23,
      note: "FCF normalizado por ciclo de capex de memoria (ficticio).",
    },
  } as any,
  sectorModelNote: { sector_type: "standard", detalle: "Modelo estándar de flujo de caja descontado." },
  noiseVsReality: {
    marketSaw: "El mercado penalizó la acción por dos años de caída en precios de memoria.",
    nuvosReality: "Los fundamentos de capacidad y demanda de IA sugieren que el ciclo ya giró al alza.",
  },
  actionPlan: {
    profile: "Inversor paciente, cómodo con ciclicidad sectorial.",
    strategy: "Construir posición de forma escalonada mientras el descuento sobre valor estimado se mantenga amplio.",
  },
};

export const luxFixtureEditorial: QualitativeContentDraft = {
  ticker: "NOVA",
  review_status: "published",
  is_current: true,
  business_model_summary:
    "Nova diseña, fabrica y vende memoria DRAM y NAND flash, componentes esenciales en centros de datos, computadoras, teléfonos, autos y dispositivos de inteligencia artificial. Vende principalmente a fabricantes de servidores, laptops y smartphones a través de contratos de suministro de mediano plazo. Su ventaja es la escala: solo tres compañías en el mundo pueden fabricar memoria avanzada al nivel de calidad y volumen que exige la industria.",
  sells_summary: "Memoria DRAM y NAND flash para centros de datos, PCs, móviles y automotriz.",
  customers_summary: "Fabricantes de servidores de IA, OEMs de laptops y fabricantes de smartphones.",
  moat_summary: "Escala de manufactura y contratos de largo plazo con los mayores compradores de memoria del mundo.",
  moat: [
    {
      type: "escala",
      explanation:
        "Construir una planta de memoria de última generación cuesta más de $15,000 millones de dólares y toma entre tres y cuatro años en alcanzar rendimiento de producción competitivo. Esto deja la industria en manos de solo tres fabricantes globales.",
      evidence: "Reportes de inversión de capital de la industria (ficticio, prototipo).",
      weakening_factors: "Subsidios estatales a nuevos entrantes en Asia podrían acelerar la curva de aprendizaje de un cuarto competidor.",
      source_name: "Informe sectorial (ficticio)",
      source_document_date: "2026-11-01",
      source_accessed_at: "2026-12-01",
      confidence: "alta",
    },
  ],
  risks: [
    {
      category: "Ciclicidad de precios",
      fact_type: "hecho",
      explanation:
        "Los precios de la memoria son históricamente muy cíclicos: pueden caer más de 40% en un año de sobreoferta, lo que puede generar grandes oscilaciones en ingresos y márgenes de un trimestre a otro.",
      evidence: "Historial de precios de memoria DRAM/NAND de la industria (ficticio).",
      watch_indicator: "Vigilar anuncios de expansión de capacidad de los tres fabricantes principales.",
      uncertainty: "El momento exacto del próximo giro del ciclo no se puede predecir con precisión.",
      source_name: "Reporte trimestral (ficticio)",
      source_document_date: "2026-10-15",
      source_accessed_at: "2026-12-01",
      confidence: "alta",
    },
    {
      category: "Intensidad de capital",
      fact_type: "hecho",
      explanation:
        "Mantener la competitividad tecnológica requiere inversiones constantes y elevadas en nuevas plantas y equipo, lo que limita el flujo de caja libre durante los años de mayor inversión.",
      evidence: "Gasto de capital reportado en los últimos 4 años (ficticio).",
      watch_indicator: "Vigilar la trayectoria de capex como % de ingresos.",
      uncertainty: "El retorno de cada nueva planta solo se confirma varios años después de la inversión inicial.",
      source_name: "Reporte anual (ficticio)",
      source_document_date: "2026-09-20",
      source_accessed_at: "2026-12-01",
      confidence: "alta",
    },
    {
      category: "Competencia intensa",
      fact_type: "interpretacion",
      explanation:
        "Compite contra otros dos fabricantes de escala comparable, ambos con capacidad de inversión similar — ninguno de los tres puede ganar participación de mercado de forma sostenida sin una ventaja tecnológica clara.",
      evidence: "Participación de mercado relativa de los tres fabricantes (ficticio).",
      watch_indicator: "Vigilar anuncios de nueva tecnología de los competidores.",
      uncertainty: "Es una lectura razonable del mercado, no un hecho verificado por una sola fuente.",
      source_name: "Análisis sectorial (ficticio)",
      source_document_date: "2026-11-10",
      source_accessed_at: "2026-12-01",
      confidence: "media",
    },
  ],
};

export const luxFixtureLeadership: LeadershipTeaserData = {
  ceo: {
    name: "Alana Reyes",
    role_explanation:
      "Ha liderado la transformación de Nova con un enfoque en innovación, eficiencia operativa y expansión en mercados de alto crecimiento como la inteligencia artificial.",
    since: "mayo de 2017",
    source_name: "Comunicado de la compañía (ficticio)",
    confidence: "alta",
    photo_url: null,
  },
  capital_allocation: {
    fiscal_year: "FY2026",
    operating_cash_flow: 9800,
    capex: 8600,
    capex_prior_year: 7400,
    fcf_reported_ttm: 1200,
    buybacks: 500,
    buybacks_prior_year: 0,
    dividends_paid: 450,
    dividends_paid_prior_year: 430,
    summary: "Prioriza reinversión en capacidad sobre recompras durante la fase alta del ciclo de inversión.",
    source_name: "Reporte anual (ficticio)",
  },
  decisions: [
    {
      decision: "Pausó recompras de acciones durante dos años para financiar expansión de capacidad.",
      outcome: "La capacidad adicional entró en producción justo cuando la demanda de memoria para IA se aceleró.",
      uncertainty: "No es posible aislar cuánto del resultado se debe a esta decisión vs. al ciclo de mercado en general.",
      source_name: "Reporte anual (ficticio)",
    },
  ],
  incentive_alignment: {
    last_confirmed_total_compensation: { fiscal_year: "2025", amount_usd: 18500000, source_name: "Proxy statement (ficticio)" },
    compensation_2025_verified: true,
    source_name: "Proxy statement (ficticio)",
  },
  watch: ["Continuidad del equipo directivo tras el ciclo de expansión."],
};

export const luxFixtureIndustry: IndustryTeaserData = {
  competitors: [
    { segment: "Memoria avanzada", rivals: ["Rivalia Corp", "SK Hexium"], note: "Oligopolio de tres fabricantes a escala global.", source_name: "Informe sectorial (ficticio)", confidence: "alta" },
  ],
  market_share: [
    {
      segment: "Memoria DRAM global",
      scope: "Participación de mercado global (ficticio)",
      rows: [
        { name: "Nova Semiconductor", percentage: 24, is_company: true, ticker: "NOVA" },
        { name: "Rivalia Corp", percentage: 44 },
        { name: "SK Hexium", percentage: 22 },
        { name: "Otros", percentage: 10 },
      ],
      source_name: "Informe sectorial (ficticio)",
      confidence: "alta",
    },
  ],
  competitive_strength: [
    { rival: "Rivalia Corp", vs: "Nova", evidence: "Rivalia tiene mayor escala total mas Nova lidera en margen bruto.", caveat: "La brecha de escala se ha reducido en los últimos 3 años.", source_name: "Informe sectorial (ficticio)", confidence: "media" },
  ],
  industry_shifts: [
    { change: "La demanda de memoria para entrenamiento de IA creció más rápido que la oferta disponible.", what_it_means: "Los precios de memoria avanzada subieron por primera vez en dos años.", effect_on_company: "Mejora directa de márgenes para los tres fabricantes de escala.", is_prediction: false, source_name: "Informe sectorial (ficticio)", confidence: "alta" },
  ],
  watch: ["Anuncios de expansión de capacidad de los competidores."],
};
