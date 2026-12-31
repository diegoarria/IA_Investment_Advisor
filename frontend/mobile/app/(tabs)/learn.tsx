import React, { useState, useMemo, useEffect, useRef } from "react";
import {
  View, Text, TextInput, TouchableOpacity, ScrollView, FlatList,
  Modal, StyleSheet, SafeAreaView, ActivityIndicator,
  Image, Linking,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Markdown from "react-native-markdown-display";
import { router, useLocalSearchParams } from "expo-router";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useTheme, Colors } from "../../src/lib/ThemeContext";
import { chatApi, learnApi } from "../../src/lib/api";
import { useLearnStore, getNextMilestone, getUnclaimedMilestones } from "../../src/lib/learnStore";
import { useSubscriptionStore } from "../../src/lib/subscriptionStore";
import StreakMilestoneModal from "../../src/components/StreakMilestoneModal";
import QuizModal from "../../src/components/QuizModal";
import { QUIZ_DATA } from "../../src/lib/quizData";

// ─── Data ──────────────────────────────────────────────────────────────────

interface Topic {
  id: string;
  category: string;
  icon: IoniconName;
  title: string;
  prompt: string;
}

type IoniconName = React.ComponentProps<typeof Ionicons>["name"];

function getCategories(t: TFunction): { id: string; icon: IoniconName; title: string }[] {
  return [
    { id: "all",         icon: "grid-outline",         title: t("learn.categories.all") },
    { id: "basics",      icon: "library-outline",      title: t("learn.categories.basics") },
    { id: "instruments", icon: "business-outline",     title: t("learn.categories.instruments") },
    { id: "ratios",      icon: "calculator-outline",   title: t("learn.categories.ratios") },
    { id: "analysis",    icon: "analytics-outline",    title: t("learn.categories.analysis") },
    { id: "strategies",  icon: "flag-outline",         title: t("learn.categories.strategies") },
    { id: "trading",     icon: "flash-outline",        title: t("learn.categories.trading") },
    { id: "psychology",  icon: "bulb-outline",         title: t("learn.categories.psychology") },
    { id: "macro",       icon: "earth-outline",        title: t("learn.categories.macro") },
    { id: "markets",     icon: "globe-outline",        title: t("learn.categories.markets") },
    { id: "mexico",      icon: "location-outline",     title: t("learn.categories.mexico") },
    { id: "companies",   icon: "briefcase-outline",    title: t("learn.categories.companies") },
  ];
}

function getTopics(t: TFunction): Topic[] {
    return [
    // Básicos
    { id: "etf",       category: "basics",      icon: "layers-outline",           title: t("learn.topics.etf"),                    prompt: "Explícame qué es un ETF de forma completa. Incluye: definición, cómo funciona, tipos, ventajas y desventajas, ejemplos populares y diferencia con un fondo mutuo. Usa ejemplos concretos." },
    { id: "accion",    category: "basics",      icon: "trending-up-outline",      title: t("learn.topics.accion"),               prompt: "Explícame qué es una acción bursátil. Incluye: definición, tipos (ordinaria vs preferente), derechos del accionista, cómo se compra/vende y qué mueve el precio." },
    { id: "bono",      category: "basics",      icon: "document-text-outline",    title: t("learn.topics.bono"),                  prompt: "Explícame qué es un bono. Incluye: cómo funciona el cupón, tipos de bonos, diferencia con acciones, riesgo y rendimiento, y cuándo conviene invertir en bonos." },
    { id: "dividendo", category: "basics",      icon: "cash-outline",             title: t("learn.topics.dividendo"),             prompt: "Explícame qué son los dividendos. Incluye: cómo funcionan, dividend yield, ex-dividend date, empresas que pagan bien y la estrategia de inversión por dividendos." },
    { id: "indice",    category: "basics",      icon: "list-outline",             title: t("learn.topics.indice"),     prompt: "Explícame qué es un índice bursátil. Incluye: S&P 500, NASDAQ, Dow Jones, IPC México, cómo se calculan y cómo invertir en un índice." },
    { id: "interes_c", category: "basics",      icon: "rocket-outline",           title: t("learn.topics.interes_c"),      prompt: "Explícame el interés compuesto y por qué es tan poderoso. Incluye: cómo funciona, ejemplos con números, la regla del 72 y cómo aprovecharlo." },
    { id: "inflacion", category: "basics",      icon: "arrow-up-outline",         title: t("learn.topics.inflacion"),              prompt: "Explícame la inflación y su impacto en las inversiones. Incluye: cómo erosiona el capital, activos que protegen contra ella y estrategias para invertir en contextos inflacionarios." },
    { id: "liquidez",  category: "basics",      icon: "water-outline",            title: t("learn.topics.liquidez"),               prompt: "Explícame qué es la liquidez en finanzas e inversiones. Incluye: por qué importa, activos líquidos vs ilíquidos, el trade-off rendimiento-liquidez y cuánta liquidez mantener en un portafolio." },

    // Instrumentos
    { id: "crypto",    category: "instruments", icon: "logo-bitcoin",             title: t("learn.topics.crypto"),          prompt: "Explícame las criptomonedas como inversión. Incluye: qué son, Bitcoin vs Ethereum vs altcoins, volatilidad, casos de uso reales, riesgos y cómo integrarlas en un portafolio." },
    { id: "reit",      category: "instruments", icon: "business-outline",         title: t("learn.topics.reit"),                  prompt: "Explícame qué son los REITs. Incluye: cómo funcionan, tipos, rendimientos históricos, su equivalente en México (FIBRAS) y cómo añadirlos a un portafolio." },
    { id: "commodities",category:"instruments", icon: "cube-outline",             title: t("learn.topics.commodities"),            prompt: "Explícame los commodities como inversión. Incluye: tipos (oro, petróleo, agrícolas), cómo invertir en ellos (futuros, ETFs), por qué sirven como cobertura y su comportamiento en distintos ciclos." },
    { id: "derivados", category: "instruments", icon: "git-branch-outline",       title: t("learn.topics.derivados"),              prompt: "Explícame qué son los derivados financieros (opciones, futuros, swaps). Incluye: cómo funcionan, para qué sirven (cobertura vs especulación), y por qué son complejos y riesgosos para principiantes." },

    // Análisis
    { id: "pe_ratio",  category: "analysis",    icon: "calculator-outline",       title: t("learn.topics.pe_ratio"),              prompt: "Explícame el P/E Ratio (Price-to-Earnings). Incluye: cómo se calcula, qué significa, P/E alto vs bajo, comparación entre sectores, el PEG ratio y sus limitaciones." },
    { id: "roe",       category: "analysis",    icon: "trophy-outline",           title: t("learn.topics.roe"),                    prompt: "Explícame el ROE (Return on Equity). Incluye: cómo se calcula, qué indica de la calidad del negocio, cómo compararlo, su relación con ROA y ROIC, y ejemplos con empresas reales." },
    { id: "dcf",       category: "analysis",    icon: "hourglass-outline",        title: t("learn.topics.dcf"),          prompt: "Explícame el modelo de valuación DCF (Discounted Cash Flow). Incluye: concepto de valor presente, cómo estimar flujos futuros, tasa de descuento, valor terminal y limitaciones del modelo." },
    { id: "tec",       category: "analysis",    icon: "stats-chart-outline",      title: t("learn.topics.tec"),       prompt: "Explícame el análisis técnico. Incluye: principios básicos, indicadores clave (RSI, MACD, medias móviles), soporte y resistencia, patrones de velas y debate vs análisis fundamental." },
    { id: "fund",      category: "analysis",    icon: "search-outline",           title: t("learn.topics.fund"),   prompt: "Explícame el análisis fundamental de empresas paso a paso. Incluye: ingresos, márgenes, deuda, crecimiento, cómo leer balance y estado de resultados, y métricas clave." },
    { id: "estados",   category: "analysis",    icon: "reader-outline",           title: t("learn.topics.estados"),    prompt: "Explícame cómo leer los estados financieros de una empresa. Incluye: balance general, estado de resultados, flujo de efectivo, y qué buscar en cada uno como inversionista." },
    { id: "moat",      category: "analysis",    icon: "shield-outline",           title: t("learn.topics.moat"),    prompt: "Explícame el concepto de 'moat' o ventaja competitiva (Warren Buffett). Incluye: tipos de moat, cómo identificarlos y ejemplos de empresas con moat fuerte vs débil." },
    { id: "ebitda",    category: "analysis",    icon: "bar-chart-outline",        title: t("learn.topics.ebitda"),                 prompt: "Explícame qué es el EBITDA y para qué sirve en el análisis de empresas. Incluye: cómo se calcula, por qué se usa, sus limitaciones y cómo usarlo para comparar empresas." },

    // Estrategias
    { id: "dca",       category: "strategies",  icon: "calendar-outline",         title: t("learn.topics.dca"),  prompt: "Explícame la estrategia DCA (Dollar Cost Averaging). Incluye: cómo funciona, por qué reduce el riesgo de timing, comparación con lump sum, cuándo conviene y cómo implementarla." },
    { id: "diversif",  category: "strategies",  icon: "pie-chart-outline",        title: t("learn.topics.diversif"),        prompt: "Explícame la diversificación en inversiones. Incluye: por qué funciona, correlación de activos, diversificación por tipo/sector/geografía, cuánto es suficiente y el costo de sobre-diversificar." },
    { id: "value_inv", category: "strategies",  icon: "diamond-outline",          title: t("learn.topics.value_inv"),        prompt: "Explícame el Value Investing (Buffett y Graham). Incluye: principios fundamentales, margen de seguridad, cómo encontrar empresas subvaloradas y por qué es difícil de ejecutar." },
    { id: "growth_inv",category: "strategies",  icon: "leaf-outline",             title: t("learn.topics.growth_inv"),       prompt: "Explícame el Growth Investing. Incluye: qué busca, métricas clave (TAM, revenue growth, gross margin), diferencias con value investing y riesgos de múltiplos altos." },
    { id: "pasivo",    category: "strategies",  icon: "moon-outline",             title: t("learn.topics.pasivo"),       prompt: "Explícame la inversión pasiva vs activa. Incluye: fondos index, la evidencia de que la mayoría de fondos activos no superan al índice, el argumento de Jack Bogle y cómo construir un portafolio pasivo." },
    { id: "rebalanceo",category: "strategies",  icon: "refresh-outline",          title: t("learn.topics.rebalanceo"),             prompt: "Explícame el rebalanceo de portafolios. Incluye: por qué es necesario, rebalanceo por tiempo vs umbral, consecuencias fiscales y su impacto en el rendimiento." },
    { id: "cobertura", category: "strategies",  icon: "shield-checkmark-outline", title: t("learn.topics.cobertura"),    prompt: "Explícame el hedging o cobertura en inversiones. Incluye: qué es, para qué sirve, herramientas comunes (opciones, ETFs inversos), costos y cuándo tiene sentido para un inversor individual." },

    // Psicología
    { id: "sesgo_c",   category: "psychology",  icon: "eye-outline",              title: t("learn.topics.sesgo_c"), prompt: "Explícame el sesgo de confirmación en inversiones. Incluye: cómo nos afecta, ejemplos concretos, cómo lleva a pérdidas y estrategias para contrarrestarlo." },
    { id: "aversion",  category: "psychology",  icon: "alert-circle-outline",     title: t("learn.topics.aversion"), prompt: "Explícame la aversión a la pérdida (Kahneman & Tversky). Incluye: por qué las pérdidas duelen más que las ganancias, cómo afecta las decisiones y cómo manejarla." },
    { id: "fomo",      category: "psychology",  icon: "flash-outline",            title: t("learn.topics.fomo"),                   prompt: "Explícame el FOMO (Fear Of Missing Out) en inversiones. Incluye: por qué es dañino, casos históricos (cripto 2021, GME) y estrategias para no dejarse llevar." },
    { id: "herd",      category: "psychology",  icon: "people-outline",           title: t("learn.topics.herd"),prompt: "Explícame el comportamiento de manada en mercados. Incluye: por qué ocurre, cómo genera burbujas y crashes, ejemplos históricos y cómo un inversor racional puede aprovecharlo." },
    { id: "ancla",     category: "psychology",  icon: "pin-outline",           title: t("learn.topics.ancla"),       prompt: "Explícame el sesgo de anclaje en inversiones. Incluye: qué es, cómo nos afecta al evaluar precios y valoraciones, ejemplos concretos y cómo evitarlo." },

    // Mercados
    { id: "bull_bear", category: "markets",     icon: "swap-vertical-outline",    title: t("learn.topics.bull_bear"),   prompt: "Explícame la diferencia entre mercado alcista y bajista. Incluye: definiciones, duración histórica promedio, cómo comportarse en cada fase y por qué predecirlos es casi imposible." },
    { id: "tasas",     category: "markets",     icon: "home-outline",             title: t("learn.topics.tasas"),      prompt: "Explícame el impacto de las tasas de interés en los mercados. Incluye: cómo la Fed y Banxico afectan los mercados, relación con bonos, impacto en acciones growth vs value y el ciclo económico." },
    { id: "recesion",  category: "markets",     icon: "trending-down-outline",    title: t("learn.topics.recesion"),              prompt: "Explícame qué es una recesión económica y cómo afecta las inversiones. Incluye: definición técnica, indicadores que la anticipan, sectores que resisten mejor y estrategias para proteger el portafolio." },
    { id: "forex",     category: "markets",     icon: "swap-horizontal-outline",  title: t("learn.topics.forex"),                 prompt: "Explícame el mercado Forex. Incluye: cómo funciona, pares más importantes, qué mueve los tipos de cambio, diferencias con la bolsa y por qué es tan riesgoso para principiantes." },

    // México
    { id: "cetes",     category: "mexico",      icon: "wallet-outline",           title: t("learn.topics.cetes"),                 prompt: "Explícame los CETES en México. Incluye: cómo funcionan, plazos, rendimientos, cómo comprarlos en cetesdirecto.com.mx, ventajas fiscales y si convienen para distintos perfiles." },
    { id: "fibras",    category: "mexico",      icon: "construct-outline",        title: t("learn.topics.fibras"),                prompt: "Explícame las FIBRAS mexicanas (REITs de México). Incluye: cómo funcionan, principales FIBRAS del mercado, rendimientos típicos, ventajas fiscales y cómo invertir." },
    { id: "bmv",       category: "mexico",      icon: "stats-chart-outline",      title: t("learn.topics.bmv"),  prompt: "Explícame cómo funciona la Bolsa Mexicana de Valores. Incluye: estructura, índices (IPC, INMEX), principales empresas, diferencias con Wall Street y cómo acceder siendo mexicano." },
    { id: "gbm",       category: "mexico",      icon: "phone-portrait-outline",   title: t("learn.topics.gbm"), prompt: "Explícame cómo un mexicano puede invertir en mercados internacionales. Incluye: brokers disponibles (GBM+, BIVA, Interactive Brokers), requisitos, implicaciones fiscales (SAT), y recomendaciones para comenzar." },

    // Empresas
    { id: "nvidia",    category: "companies",   icon: "hardware-chip-outline",    title: t("learn.topics.nvidia"),                prompt: "Explícame el modelo de negocio de NVIDIA. Incluye: cómo gana dinero, su posición en GPUs para IA, moat competitivo, métricas financieras clave y principales riesgos." },
    { id: "apple",     category: "companies",   icon: "phone-portrait-outline",   title: t("learn.topics.apple"),                 prompt: "Explícame el modelo de negocio de Apple. Incluye: hardware vs servicios, el ecosistema como moat, métricas clave, programa de recompra de acciones y riesgos a largo plazo." },
    { id: "amazon",    category: "companies",   icon: "storefront-outline",       title: t("learn.topics.amazon"),                prompt: "Explícame el modelo de negocio de Amazon. Incluye: retail vs AWS vs publicidad, cómo AWS subsidia el retail, métricas clave y principales riesgos competitivos." },
    { id: "microsoft", category: "companies",   icon: "desktop-outline",          title: t("learn.topics.microsoft"),             prompt: "Explícame el modelo de negocio de Microsoft. Incluye: sus segmentos (Azure, Office, gaming), su transformación cloud, moat competitivo, métricas financieras y perspectivas de IA." },
    { id: "tesla",     category: "companies",   icon: "car-outline",              title: t("learn.topics.tesla"),                 prompt: "Explícame el modelo de negocio de Tesla. Incluye: más allá del carro eléctrico (energía, software, robo-taxi), su posición competitiva, los riesgos principales y por qué es tan debatida su valuación." },
    { id: "alphabet",  category: "companies",   icon: "search-outline",           title: t("learn.topics.alphabet"),     prompt: "Eres una enciclopedia financiera. Explica el modelo de negocio de Alphabet (Google). Incluye: segmentos de ingresos (Search, YouTube, Cloud, Other Bets), su moat publicitario, métricas clave y riesgos regulatorios." },
    { id: "meta_co",   category: "companies",   icon: "people-outline",           title: t("learn.topics.meta_co"),                  prompt: "Eres una enciclopedia financiera. Explica el modelo de negocio de Meta. Incluye: ingresos por publicidad, metaverso y Reality Labs, dominio en redes sociales, métricas de usuarios y sus principales riesgos." },
    { id: "berkshire", category: "companies",   icon: "school-outline",           title: t("learn.topics.berkshire"),    prompt: "Eres una enciclopedia financiera. Explica Berkshire Hathaway: el modelo de holding de Buffett, principales subsidiarias, cómo evaluar su valor intrínseco y sus diferencias con un ETF." },
    { id: "jpmorgan",  category: "companies",   icon: "card-outline",             title: t("learn.topics.jpmorgan"),        prompt: "Eres una enciclopedia financiera. Explica JPMorgan Chase como inversión: líneas de negocio, cómo se valúan los bancos y métricas clave como ROE y P/B." },
    { id: "femsa",     category: "companies",   icon: "beer-outline",             title: t("learn.topics.femsa"),                 prompt: "Eres una enciclopedia financiera. Explica FEMSA: sus divisiones (Coca-Cola FEMSA, OXXO, salud), cotización en BMV y NYSE, y por qué es relevante para el inversionista mexicano." },

    // ── BÁSICOS NUEVOS ───────────────────────────────────────────────────────
    { id: "ticker",     category: "basics",      icon: "text-outline",             title: t("learn.topics.ticker"),                prompt: "Eres una enciclopedia financiera. Explica qué es un ticker bursátil: definición, cómo se asigna, diferencia entre NYSE/NASDAQ/BMV, ejemplos y por qué importa al operar." },
    { id: "spread",     category: "basics",      icon: "resize-outline",           title: t("learn.topics.spread"),        prompt: "Eres una enciclopedia financiera. Explica el spread bid-ask: qué es, cómo afecta al inversor, diferencia en activos líquidos vs ilíquidos y cómo minimizarlo." },
    { id: "market_cap", category: "basics",      icon: "podium-outline",           title: t("learn.topics.market_cap"), prompt: "Eres una enciclopedia financiera. Explica la capitalización de mercado: cómo se calcula, diferencia entre large/mid/small cap, por qué no es lo mismo que el valor de la empresa." },
    { id: "broker",     category: "basics",      icon: "business-outline",         title: t("learn.topics.broker"), prompt: "Eres una enciclopedia financiera. Explica qué es un broker: tipos, cómo funcionan, cómo elegir uno, comisiones, regulación y diferencia entre broker de descuento y full-service." },
    { id: "beta_b",     category: "basics",      icon: "cellular-outline",         title: t("learn.topics.beta_b"),                  prompt: "Eres una enciclopedia financiera. Explica el Beta: cómo se calcula, beta > 1 vs < 1, beta negativa, relación con el mercado y sus limitaciones." },
    { id: "alpha_b",    category: "basics",      icon: "trophy-outline",           title: t("learn.topics.alpha_b"),                 prompt: "Eres una enciclopedia financiera. Explica el Alpha: qué significa generarlo, cómo se calcula, por qué es difícil de obtener consistentemente y su relación con el beta." },
    { id: "benchmark",  category: "basics",      icon: "checkmark-circle-outline", title: t("learn.topics.benchmark"),             prompt: "Eres una enciclopedia financiera. Explica el benchmark: cómo se usa para evaluar fondos, los más comunes (S&P 500, MSCI World) y por qué casi nadie supera al benchmark consistentemente." },
    { id: "ipo",        category: "basics",      icon: "rocket-outline",           title: t("learn.topics.ipo"),  prompt: "Eres una enciclopedia financiera. Explica el proceso de IPO: cómo funciona, rol de los bancos de inversión, lock-up period, cómo participar, riesgos y ejemplos históricos notables." },
    { id: "split",      category: "basics",      icon: "cut-outline",              title: t("learn.topics.split"),           prompt: "Eres una enciclopedia financiera. Explica el stock split: qué es, por qué lo hacen las empresas, efecto real en el valor, reverse split y ejemplos (Apple, Tesla, Nvidia)." },
    { id: "buyback",    category: "basics",      icon: "repeat-outline",           title: t("learn.topics.buyback"),    prompt: "Eres una enciclopedia financiera. Explica la recompra de acciones: por qué las empresas lo hacen, impacto en el EPS y precio, cuándo es bueno vs señal negativa." },
    { id: "short_sell", category: "basics",      icon: "trending-down-outline",    title: t("learn.topics.short_sell"), prompt: "Eres una enciclopedia financiera. Explica la venta en corto: cómo funciona, el riesgo de pérdida ilimitada, el short squeeze, por qué los reguladores la limitan y ejemplos famosos." },
    { id: "apalanc",    category: "basics",      icon: "bar-chart-outline",        title: t("learn.topics.apalanc"),        prompt: "Eres una enciclopedia financiera. Explica el apalancamiento: cómo amplifica ganancias Y pérdidas, margin trading, el riesgo de ruina y cuándo tiene sentido usarlo." },
    { id: "blue_chips", category: "basics",      icon: "diamond-outline",          title: t("learn.topics.blue_chips"),            prompt: "Eres una enciclopedia financiera. Explica las empresas blue chip: criterios, ventajas como inversión, diferencia con growth stocks y por qué son la columna vertebral de portafolios conservadores." },
    { id: "earnings_n", category: "basics",      icon: "calendar-outline",         title: t("learn.topics.earnings_n"), prompt: "Eres una enciclopedia financiera. Explica el earnings season: qué informan las empresas, EPS vs consenso, guidance, reacción del mercado y cómo prepararse para los reportes trimestrales." },
    { id: "volatil",    category: "basics",      icon: "pulse-outline",            title: t("learn.topics.volatil"),           prompt: "Eres una enciclopedia financiera. Explica la volatilidad: definición estadística, volatilidad histórica vs implícita, VIX, por qué puede ser oportunidad y cómo afecta a distintos inversores." },
    { id: "portafolio", category: "basics",      icon: "briefcase-outline",        title: t("learn.topics.portafolio"), prompt: "Eres una enciclopedia financiera. Explica cómo construir un portafolio: tipos de activos, teoría de Markowitz, frontera eficiente y asignación por perfil de riesgo." },
    { id: "rendimiento",category: "basics",      icon: "stats-chart-outline",      title: t("learn.topics.rendimiento"), prompt: "Eres una enciclopedia financiera. Explica los tipos de rendimiento: retorno total, anualizado, CAGR, retorno ajustado por riesgo y diferencia entre nominal y real." },

    // ── INSTRUMENTOS NUEVOS ──────────────────────────────────────────────────
    { id: "opciones",   category: "instruments", icon: "ticket-outline",           title: t("learn.topics.opciones"),  prompt: "Eres una enciclopedia financiera. Explica las opciones: calls y puts, los 4 roles básicos, prima, strike price, fecha de expiración y usos para cobertura y especulación." },
    { id: "calls_puts", category: "instruments", icon: "call-outline",             title: t("learn.topics.calls_puts"),          prompt: "Eres una enciclopedia financiera. Explica calls y puts en detalle: definición, cuándo se usan, el profit/loss con ejemplos numéricos, valor intrínseco vs temporal y las gregas básicas." },
    { id: "futuros_i",  category: "instruments", icon: "time-outline",             title: t("learn.topics.futuros_i"),  prompt: "Eres una enciclopedia financiera. Explica los contratos de futuros: cómo funcionan, quiénes los usan, contango vs backwardation, el rol del margen y ejemplos en commodities." },
    { id: "fondos_m",   category: "instruments", icon: "folder-outline",           title: t("learn.topics.fondos_m"),         prompt: "Eres una enciclopedia financiera. Explica los fondos mutuos: cómo funcionan, diferencia con ETFs, tipos, comisiones y por qué el expense ratio es crítico a largo plazo." },
    { id: "bonos_c",    category: "instruments", icon: "newspaper-outline",        title: t("learn.topics.bonos_c"),    prompt: "Eres una enciclopedia financiera. Explica los bonos corporativos: diferencia con bonos gubernamentales, calificaciones crediticias, spread sobre tesoros y riesgo de incumplimiento." },
    { id: "hy_bonds",   category: "instruments", icon: "warning-outline",          title: t("learn.topics.hy_bonds"), prompt: "Eres una enciclopedia financiera. Explica los bonos de alto rendimiento: por qué pagan más, calificación crediticia, comportamiento durante recesiones y el riesgo de default." },
    { id: "stablecoin", category: "instruments", icon: "logo-usd",                 title: t("learn.topics.stablecoin"),           prompt: "Eres una enciclopedia financiera. Explica las stablecoins: tipos, riesgos principales (colapso de UST/LUNA), su uso en DeFi y si son alternativa válida de ahorro." },
    { id: "defi",       category: "instruments", icon: "link-outline",             title: t("learn.topics.defi"),                  prompt: "Eres una enciclopedia financiera. Explica DeFi: qué es, protocolos principales, yield farming, los riesgos reales (bugs, rug pulls) y por qué es disruptivo pero peligroso." },
    { id: "priv_eq",    category: "instruments", icon: "lock-closed-outline",      title: t("learn.topics.priv_eq"),        prompt: "Eres una enciclopedia financiera. Explica el private equity: cómo funciona, LBOs, venture capital vs buyout, cómo acceder y rendimientos históricos vs mercado público." },
    { id: "vc",         category: "instruments", icon: "leaf-outline",             title: t("learn.topics.vc"),       prompt: "Eres una enciclopedia financiera. Explica el venture capital: etapas (seed, Series A/B/C), cómo piensan los VCs (power law), diferencia con angel investing y por qué el 90% de startups fracasa." },
    { id: "tips_b",     category: "instruments", icon: "shield-outline",           title: t("learn.topics.tips_b"), prompt: "Eres una enciclopedia financiera. Explica los TIPS: cómo protegen contra la inflación, cómo funciona el ajuste del principal, cuándo convienen y su equivalente en México (Udibonos)." },

    // ── RATIOS Y MÉTRICAS (nueva categoría) ─────────────────────────────────
    { id: "eps",        category: "ratios",      icon: "cash-outline",             title: t("learn.topics.eps"), prompt: "Eres una enciclopedia financiera. Explica el EPS: cómo se calcula, básico vs diluido, cómo las recompras lo inflan artificialmente y cómo usarlo con el P/E." },
    { id: "revenue",    category: "ratios",      icon: "trending-up-outline",      title: t("learn.topics.revenue"),    prompt: "Eres una enciclopedia financiera. Explica el revenue: top line vs bottom line, cómo analizar la calidad y por qué empresas con pérdidas se valúan altísimo." },
    { id: "gross_mg",   category: "ratios",      icon: "git-merge-outline",        title: t("learn.topics.gross_mg"),          prompt: "Eres una enciclopedia financiera. Explica el margen bruto: cómo se calcula, qué dice del modelo de negocio y comparación por sector (software >70% vs retail <30%)." },
    { id: "net_mg",     category: "ratios",      icon: "checkmark-done-outline",   title: t("learn.topics.net_mg"),           prompt: "Eres una enciclopedia financiera. Explica el margen neto: cómo se calcula, diferencia con margen operativo y bruto y las trampas contables que lo distorsionan." },
    { id: "fcf",        category: "ratios",      icon: "wallet-outline",           title: t("learn.topics.fcf"),  prompt: "Eres una enciclopedia financiera. Explica el FCF: por qué es más importante que las ganancias contables, cómo se calcula, FCF yield y la trampa del FCF negativo en empresas en crecimiento." },
    { id: "de_ratio",   category: "ratios",      icon: "scale-outline",            title: t("learn.topics.de_ratio"),   prompt: "Eres una enciclopedia financiera. Explica el ratio D/E: niveles saludables por sector, diferencia entre deuda buena y mala, Net Debt vs Gross Debt." },
    { id: "ps_ratio",   category: "ratios",      icon: "pricetag-outline",         title: t("learn.topics.ps_ratio"),             prompt: "Eres una enciclopedia financiera. Explica el P/S ratio: cuándo usarlo, niveles por sector, sus limitaciones vs P/E y cómo interpretar múltiplos altos." },
    { id: "pb_ratio",   category: "ratios",      icon: "book-outline",             title: t("learn.topics.pb_ratio"),             prompt: "Eres una enciclopedia financiera. Explica el P/B ratio: qué es el valor en libros, cuándo P/B < 1 es señal de valor y por qué es más útil en bancos que en tech." },
    { id: "ev_ebitda",  category: "ratios",      icon: "business-outline",         title: t("learn.topics.ev_ebitda"),             prompt: "Eres una enciclopedia financiera. Explica el EV/EBITDA: qué es el enterprise value, por qué es mejor que P/E para comparar empresas y múltiplos razonables por sector." },
    { id: "peg_r",      category: "ratios",      icon: "speedometer-outline",      title: t("learn.topics.peg_r"),             prompt: "Eres una enciclopedia financiera. Explica el PEG ratio: cómo combina P/E con crecimiento, qué significa PEG < 1 y por qué Peter Lynch lo popularizó." },
    { id: "div_yield",  category: "ratios",      icon: "cash-outline",             title: t("learn.topics.div_yield"),        prompt: "Eres una enciclopedia financiera. Explica el dividend yield: cómo se calcula, la trampa del yield alto, yield sostenible vs insostenible y dividend growth investing." },
    { id: "payout_r",   category: "ratios",      icon: "send-outline",             title: t("learn.topics.payout_r"),          prompt: "Eres una enciclopedia financiera. Explica el payout ratio: qué es, payout > 100% como alarma y cómo las mejores empresas balancean dividendos con recompras." },
    { id: "sharpe_r",   category: "ratios",      icon: "bar-chart-outline",        title: t("learn.topics.sharpe_r"),          prompt: "Eres una enciclopedia financiera. Explica el Sharpe Ratio: retorno ajustado por riesgo, cómo se calcula, qué significa > 1 y la diferencia con el Sortino Ratio." },
    { id: "drawdown_r", category: "ratios",      icon: "arrow-down-outline",       title: t("learn.topics.drawdown_r"),              prompt: "Eres una enciclopedia financiera. Explica el drawdown: maximum drawdown, recuperación, por qué una caída del 50% requiere 100% para recuperarse y cómo comparar estrategias." },
    { id: "cagr_r",     category: "ratios",      icon: "trending-up-outline",      title: t("learn.topics.cagr_r"),                  prompt: "Eres una enciclopedia financiera. Explica el CAGR: cómo se calcula, diferencia con promedio simple y por qué es la métrica correcta para comparar inversiones a largo plazo." },
    { id: "roic_r",     category: "ratios",      icon: "refresh-circle-outline",   title: t("learn.topics.roic_r"),                  prompt: "Eres una enciclopedia financiera. Explica el ROIC: por qué Buffett y Munger lo consideran la métrica más importante, cómo se calcula y qué ROIC indica un moat verdadero." },
    { id: "wacc_r",     category: "ratios",      icon: "funnel-outline",           title: t("learn.topics.wacc_r"),                  prompt: "Eres una enciclopedia financiera. Explica el WACC: para qué sirve en valuación DCF, sus componentes y por qué pequeños cambios tienen gran impacto en la valuación." },
    { id: "ev_r",       category: "ratios",      icon: "business-outline",         title: t("learn.topics.ev_r"), prompt: "Eres una enciclopedia financiera. Explica el Enterprise Value: qué incluye, por qué es mejor que el market cap para adquisiciones y cómo se usa en múltiplos." },

    // ── ANÁLISIS NUEVOS ──────────────────────────────────────────────────────
    { id: "vix_a",      category: "analysis",    icon: "warning-outline",          title: t("learn.topics.vix_a"), prompt: "Eres una enciclopedia financiera. Explica el VIX: qué mide, cómo interpretarlo (>30 = pánico), por qué sube cuando el mercado cae y cómo usarlo como señal contraria." },
    { id: "rsi_a",      category: "analysis",    icon: "fitness-outline",          title: t("learn.topics.rsi_a"),                   prompt: "Eres una enciclopedia financiera. Explica el RSI: cómo se calcula, sobrecompra (>70) y sobreventa (<30), divergencias como señal poderosa y sus limitaciones." },
    { id: "macd_a",     category: "analysis",    icon: "git-branch-outline",       title: t("learn.topics.macd_a"),                  prompt: "Eres una enciclopedia financiera. Explica el MACD: sus tres componentes, cómo generar señales de compra/venta y por qué es uno de los indicadores más usados." },
    { id: "bollinger",  category: "analysis",    icon: "ellipse-outline",          title: t("learn.topics.bollinger"),   prompt: "Eres una enciclopedia financiera. Explica las Bandas de Bollinger: cómo se construyen, la contracción, el squeeze y sus limitaciones en tendencias fuertes." },
    { id: "fibonacci",  category: "analysis",    icon: "infinite-outline",         title: t("learn.topics.fibonacci"),             prompt: "Eres una enciclopedia financiera. Explica los niveles de Fibonacci: los retrocesos clásicos (23.6%, 38.2%, 61.8%), por qué el mercado los respeta y el debate sobre profecía autocumplida." },
    { id: "soporte_r",  category: "analysis",    icon: "layers-outline",           title: t("learn.topics.soporte_r"), prompt: "Eres una enciclopedia financiera. Explica soporte y resistencia: cómo identificarlos, cambio de polaridad, niveles psicológicos y cómo el volumen confirma una ruptura." },
    { id: "prom_mov",   category: "analysis",    icon: "remove-outline",           title: t("learn.topics.prom_mov"),        prompt: "Eres una enciclopedia financiera. Explica las medias móviles: SMA vs EMA, golden cross y death cross, la MA de 200 días como soporte histórico y sus limitaciones." },
    { id: "candlestick",category: "analysis",    icon: "podium-outline",           title: t("learn.topics.candlestick"),       prompt: "Eres una enciclopedia financiera. Explica las velas japonesas: anatomía de una vela, los patrones más fiables (doji, hammer, engulfing) y cómo combinarlos con volumen." },

    // ── TRADING ACTIVO (nueva categoría) ────────────────────────────────────
    { id: "buy_hold",   category: "trading",     icon: "time-outline",             title: t("learn.topics.buy_hold"),          prompt: "Eres una enciclopedia financiera. Explica el Buy and Hold: la evidencia académica, por qué bate a la mayoría de estrategias activas y el papel de los impuestos y comisiones." },
    { id: "swing_t",    category: "trading",     icon: "trending-up-outline",      title: t("learn.topics.swing_t"),         prompt: "Eres una enciclopedia financiera. Explica el swing trading: holding de días a semanas, cómo identificar swings, herramientas usadas y por qué muy pocos son rentables consistentemente." },
    { id: "day_t",      category: "trading",     icon: "flash-outline",            title: t("learn.topics.day_t"),           prompt: "Eres una enciclopedia financiera. Explica el day trading: estadísticas de rentabilidad (>80% pierde), costos reales, requisitos de capital y por qué es más difícil que parece." },
    { id: "scalping",   category: "trading",     icon: "scan-outline",             title: t("learn.topics.scalping"),              prompt: "Eres una enciclopedia financiera. Explica el scalping: operaciones de segundos, importancia del spread, necesidad de plataformas ultra-rápidas y por qué el retail no puede competir con HFT." },
    { id: "momentum_t", category: "trading",     icon: "rocket-outline",           title: t("learn.topics.momentum_t"),              prompt: "Eres una enciclopedia financiera. Explica el momentum: la evidencia académica, cómo medirlo, momentum crash y diferencia entre momentum de precio y momentum de earnings." },
    { id: "trend_f",    category: "trading",     icon: "arrow-up-outline",         title: t("learn.topics.trend_f"),       prompt: "Eres una enciclopedia financiera. Explica el trend following: la filosofía, los Turtle Traders, características (malo en mercados laterales) y los sistemas de cruce de medias." },
    { id: "mean_rev",   category: "trading",     icon: "return-down-back-outline", title: t("learn.topics.mean_rev"),  prompt: "Eres una enciclopedia financiera. Explica la reversión a la media: la evidencia, pairs trading, problemas de implementación y cómo distinguirla de una trampa de valor." },
    { id: "position_s", category: "trading",     icon: "resize-outline",           title: t("learn.topics.position_s"),       prompt: "Eres una enciclopedia financiera. Explica el position sizing: el criterio de Kelly, el modelo de 1-2% de riesgo por operación y por qué es la diferencia entre sobrevivir y quebrar." },
    { id: "stop_loss",  category: "trading",     icon: "stop-circle-outline",      title: t("learn.topics.stop_loss"),             prompt: "Eres una enciclopedia financiera. Explica el stop loss: tipos (fijo, trailing, mental), cómo establecer niveles, el gap risk y el debate sobre stops mentales vs automáticos." },
    { id: "rr_ratio",   category: "trading",     icon: "swap-horizontal-outline",  title: t("learn.topics.rr_ratio"), prompt: "Eres una enciclopedia financiera. Explica el ratio R/R: cómo calcularlo, por qué 1:2 o 1:3 es preferible y la relación entre R/R y win rate para ser rentable." },

    // ── ESTRATEGIAS NUEVAS ───────────────────────────────────────────────────
    { id: "income_i",   category: "strategies",  icon: "cash-outline",             title: t("learn.topics.income_i"),      prompt: "Eres una enciclopedia financiera. Explica el income investing: generación de flujo regular, instrumentos usados (dividendos, bonos, REITs, covered calls) y cómo construir un portafolio de ingresos." },
    { id: "garp",       category: "strategies",  icon: "leaf-outline",             title: t("learn.topics.garp"),                  prompt: "Eres una enciclopedia financiera. Explica el GARP (Growth at Reasonable Price): la filosofía de Peter Lynch, el PEG Ratio como herramienta clave y cómo equilibra value y growth." },
    { id: "allweather", category: "strategies",  icon: "cloud-outline",            title: t("learn.topics.allweather"), prompt: "Eres una enciclopedia financiera. Explica el All Weather Portfolio de Ray Dalio: la filosofía de paridad de riesgo, la asignación (30% acciones, 40% bonos largo, etc.) y rendimiento histórico." },
    { id: "barbell",    category: "strategies",  icon: "barbell-outline",          title: t("learn.topics.barbell"),    prompt: "Eres una enciclopedia financiera. Explica la estrategia Barbell de Nassim Taleb: combinar activos muy seguros con apuestas de alto potencial, eliminar el riesgo medio y su aplicación." },
    { id: "rotacion",   category: "strategies",  icon: "sync-outline",             title: t("learn.topics.rotacion"),    prompt: "Eres una enciclopedia financiera. Explica la rotación sectorial: cómo los sectores se comportan en distintas fases del ciclo económico y cómo implementarla con ETFs sectoriales." },
    { id: "canslim",    category: "strategies",  icon: "list-outline",             title: t("learn.topics.canslim"),              prompt: "Eres una enciclopedia financiera. Explica el método CAN SLIM de William O'Neil: cada letra del acrónimo, resultados históricos y cómo aplicarlo." },
    { id: "arbitrage",  category: "strategies",  icon: "git-compare-outline",      title: t("learn.topics.arbitrage"),             prompt: "Eres una enciclopedia financiera. Explica el arbitraje: definición pura, tipos (merger, statistical, convertible), por qué es casi imposible para retail y su papel en la eficiencia del mercado." },

    // ── PSICOLOGÍA NUEVOS ────────────────────────────────────────────────────
    { id: "overconf",   category: "psychology",  icon: "happy-outline",            title: t("learn.topics.overconf"),   prompt: "Eres una enciclopedia financiera. Explica el exceso de confianza: la evidencia (los hombres operan más y ganan menos), el efecto Dunning-Kruger en finanzas y cómo contrarrestarlo." },
    { id: "disposition",category: "psychology",  icon: "cut-outline",              title: t("learn.topics.disposition"), prompt: "Eres una enciclopedia financiera. Explica el efecto de disposición: por qué vendemos ganadores pronto y aguantamos perdedores, su base en Kahneman y cómo las reglas mecánicas ayudan." },
    { id: "recency_b",  category: "psychology",  icon: "time-outline",             title: t("learn.topics.recency_b"),      prompt: "Eres una enciclopedia financiera. Explica el sesgo de recency: por qué sobrestimamos lo reciente, cómo lleva a perseguir rendimientos pasados y cómo combatirlo." },
    { id: "mental_a",   category: "psychology",  icon: "albums-outline",           title: t("learn.topics.mental_a"),   prompt: "Eres una enciclopedia financiera. Explica la contabilidad mental de Richard Thaler: por qué tratamos el dinero distinto según su origen y cómo afecta la gestión del portafolio." },
    { id: "paralysis",  category: "psychology",  icon: "pause-circle-outline",     title: t("learn.topics.paralysis"), prompt: "Eres una enciclopedia financiera. Explica la parálisis por análisis: por qué más información no lleva a mejores decisiones, la paradoja de la elección y reglas para superarla." },
    { id: "gamblers_f", category: "psychology",  icon: "dice-outline",             title: t("learn.topics.gamblers_f"),   prompt: "Eres una enciclopedia financiera. Explica la falacia del jugador: por qué creer que 'toca' tras 10 días de caída es erróneo, independencia de eventos y el hot hand fallacy." },
    { id: "hindsight",  category: "psychology",  icon: "eye-outline",              title: t("learn.topics.hindsight"), prompt: "Eres una enciclopedia financiera. Explica el hindsight bias: por qué después de cada crash creemos que era predecible y cómo el diario de inversión lo combate." },

    // ── MACROECONOMÍA (nueva categoría) ─────────────────────────────────────
    { id: "fed",        category: "macro",       icon: "business-outline",         title: t("learn.topics.fed"), prompt: "Eres una enciclopedia financiera. Explica la Fed: su mandato dual, el FOMC, cómo las decisiones de tasas afectan mercados, el 'Fed put' y quantitative easing/tightening." },
    { id: "monetary_p", category: "macro",       icon: "cash-outline",             title: t("learn.topics.monetary_p"),    prompt: "Eres una enciclopedia financiera. Explica la política monetaria: herramientas, política expansiva vs contractiva, canales de transmisión y sus rezagos de 12-18 meses." },
    { id: "fiscal_p",   category: "macro",       icon: "construct-outline",        title: t("learn.topics.fiscal_p"),       prompt: "Eres una enciclopedia financiera. Explica la política fiscal: gasto público e impuestos, el multiplicador fiscal, déficit y la interacción con la política monetaria." },
    { id: "yield_c",    category: "macro",       icon: "git-branch-outline",       title: t("learn.topics.yield_c"), prompt: "Eres una enciclopedia financiera. Explica la yield curve: curva normal vs invertida (predice recesión), el spread 10y-2y y cómo posicionarse cuando se invierte." },
    { id: "qe",         category: "macro",       icon: "print-outline",            title: t("learn.topics.qe"), prompt: "Eres una enciclopedia financiera. Explica el QE y QT: cómo la Fed expande/contrae su balance, el efecto en activos de riesgo y las consecuencias inflacionarias." },
    { id: "cape_sh",    category: "macro",       icon: "telescope-outline",        title: t("learn.topics.cape_sh"),    prompt: "Eres una enciclopedia financiera. Explica el CAPE de Shiller: por qué usar 10 años de ganancias, su historial como predictor a largo plazo y por qué no sirve para market timing." },
    { id: "pib",        category: "macro",       icon: "globe-outline",            title: t("learn.topics.pib"),             prompt: "Eres una enciclopedia financiera. Explica el PIB: cómo se mide, nominal vs real, sus componentes y por qué el crecimiento del PIB no equivale a retornos bursátiles." },
    { id: "stagflation",category: "macro",       icon: "alert-circle-outline",     title: t("learn.topics.stagflation"),           prompt: "Eres una enciclopedia financiera. Explica la stagflación: inflación alta + recesión, el episodio de los 70s, por qué es el peor escenario para bancos centrales y activos ganadores." },
    { id: "eco_cycle",  category: "macro",       icon: "sync-circle-outline",      title: t("learn.topics.eco_cycle"),       prompt: "Eres una enciclopedia financiera. Explica el ciclo económico: las 4 fases, indicadores líderes vs rezagados, duración histórica y sectores que outperforman en cada fase." },
    { id: "inflacion_m",category: "macro",       icon: "arrow-up-circle-outline",  title: t("learn.topics.inflacion_m"), prompt: "Eres una enciclopedia financiera. Explica inflación y deflación: tipos, la trampa deflacionaria japonesa, hiperinflación histórica y activos ganadores en cada escenario." },

    // ── MERCADOS NUEVOS ──────────────────────────────────────────────────────
    { id: "emergentes", category: "markets",     icon: "globe-outline",            title: t("learn.topics.emergentes"),   prompt: "Eres una enciclopedia financiera. Explica los mercados emergentes: países incluidos, por qué han underperformado al S&P, riesgos específicos (política, divisa) y cómo acceder vía ETFs." },
    { id: "margin_c",   category: "markets",     icon: "call-outline",             title: t("learn.topics.margin_c"),           prompt: "Eres una enciclopedia financiera. Explica el margin call: cómo ocurre, el efecto cascada, el caso Archegos en 2021 y cómo evitar estar expuesto a ellos." },
    { id: "short_sq",   category: "markets",     icon: "game-controller-outline",  title: t("learn.topics.short_sq"),         prompt: "Eres una enciclopedia financiera. Explica el short squeeze: cómo ocurre mecánicamente, el caso de GameStop/AMC en 2021 y las condiciones que lo hacen posible." },
    { id: "black_sw",   category: "markets",     icon: "help-circle-outline",      title: t("learn.topics.black_sw"),           prompt: "Eres una enciclopedia financiera. Explica el Cisne Negro de Taleb: eventos de baja probabilidad y alto impacto, por qué los modelos no los capturan y cómo construir un portafolio antifrágil." },
    { id: "timing_m",   category: "markets",     icon: "alarm-outline",            title: t("learn.topics.timing_m"),         prompt: "Eres una enciclopedia financiera. Explica el market timing: la evidencia de que no funciona, estudios sobre los mejores días perdidos, la alternativa del DCA y el costo de 'esperar el crash'." },

    // ── MÉXICO NUEVOS ────────────────────────────────────────────────────────
    { id: "afore",      category: "mexico",      icon: "card-outline",             title: t("learn.topics.afore"),                 prompt: "Eres una enciclopedia financiera. Explica las AFOREs: cómo funcionan, las SIEFORES por generación, cómo revisar el saldo, el impacto de las comisiones y por qué las aportaciones voluntarias son clave." },
    { id: "cnbv",       category: "mexico",      icon: "shield-checkmark-outline", title: t("learn.topics.cnbv"),                  prompt: "Eres una enciclopedia financiera. Explica la CNBV: qué regula, cómo protege al inversionista, diferencia con CONDUSEF y cómo verificar que tu institución esté regulada." },
    { id: "sic_mx",     category: "mexico",      icon: "link-outline",             title: t("learn.topics.sic_mx"),           prompt: "Eres una enciclopedia financiera. Explica el SIC de la BMV: qué son los ETFs del SIC, cómo comprar acciones extranjeras desde México sin cuenta extranjera y sus limitaciones." },
    { id: "biva",       category: "mexico",      icon: "stats-chart-outline",      title: t("learn.topics.biva"),                  prompt: "Eres una enciclopedia financiera. Explica la BIVA: diferencia con la BMV, qué instrumentos lista y su impacto en la liquidez del mercado mexicano." },
    { id: "tiie",       category: "mexico",      icon: "swap-vertical-outline",    title: t("learn.topics.tiie"),                  prompt: "Eres una enciclopedia financiera. Explica la TIIE: cómo la determina el Banxico, por qué es la referencia para créditos en México y su relación con la tasa de la Fed." },
    { id: "udibonos",   category: "mexico",      icon: "shield-outline",           title: t("learn.topics.udibonos"),              prompt: "Eres una enciclopedia financiera. Explica los Udibonos: bonos indexados a la inflación vía UDIs, cómo protegen el poder adquisitivo y cuándo convienen vs CETES." },
    { id: "sat_inv",    category: "mexico",      icon: "document-text-outline",    title: t("learn.topics.sat_inv"),     prompt: "Eres una enciclopedia financiera. Explica las obligaciones fiscales ante el SAT para inversionistas: qué se declara, tasas aplicables, retención de brokers mexicanos vs extranjeros y el FATCA." },
  ];
}

// ─── Company logos (Clearbit free logo API) ───────────────────────────────
const COMPANY_LOGOS: Record<string, string> = {
  nvidia:    "https://logo.clearbit.com/nvidia.com",
  apple:     "https://logo.clearbit.com/apple.com",
  amazon:    "https://logo.clearbit.com/amazon.com",
  microsoft: "https://logo.clearbit.com/microsoft.com",
  tesla:     "https://logo.clearbit.com/tesla.com",
};

// ─── Component ─────────────────────────────────────────────────────────────

export default function LearnScreen() {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const markdownStyles = useMemo(() => makeMarkdownStyles(colors), [colors]);
  const CATEGORIES = useMemo(() => getCategories(t), [t]);
  const TOPICS = useMemo(() => getTopics(t), [t]);

  const { streak, markTopicCompleted, markTopicId, completedTopicIds, initStreak, claimedMilestones, markMilestoneClaimed } = useLearnStore();
  const subStore = useSubscriptionStore();
  const { fetchStatus: fetchSubStatus } = subStore;
  useEffect(() => { initStreak(); }, []);

  const [pendingMilestone, setPendingMilestone] = useState<ReturnType<typeof getNextMilestone>>(null);
  const [claiming, setClaiming] = useState(false);
  const [claimSuccess, setClaimSuccess] = useState<string | null>(null);

  // Check for newly reached milestones every time streak changes
  useEffect(() => {
    const unclaimed = getUnclaimedMilestones(streak, claimedMilestones);
    if (unclaimed.length > 0 && !pendingMilestone) {
      setPendingMilestone(unclaimed[0]);
    }
  }, [streak, claimedMilestones]);

  const handleClaimMilestone = async () => {
    if (!pendingMilestone) return;
    setClaiming(true);
    let success = false;
    try {
      const res = await learnApi.claimMilestone(pendingMilestone.days);
      markMilestoneClaimed(pendingMilestone.days);
      success = true;
      // Refresh subscription if premium bonus was granted
      if (pendingMilestone.premiumBonus || res?.data?.msg_reset) {
        fetchSubStatus().catch(() => {});
      }
    } catch {}
    setClaiming(false);
    if (success) {
      const msg = pendingMilestone.premiumBonus
        ? t("learn.premiumActivated", { count: pendingMilestone.premiumBonus })
        : pendingMilestone.msgReset
        ? t("learn.messagesReset")
        : t("learn.rewardClaimed");
      setClaimSuccess(msg);
      setTimeout(() => {
        setClaimSuccess(null);
        setPendingMilestone(null);
        const remaining = getUnclaimedMilestones(streak, [...claimedMilestones, pendingMilestone!.days]);
        if (remaining.length > 0) setTimeout(() => setPendingMilestone(remaining[0]), 400);
      }, 2000);
    } else {
      setPendingMilestone(null);
    }
  };

const { topicId, cat } = useLocalSearchParams<{ topicId?: string; cat?: string }>();

  const [search, setSearch] = useState("");
  const [selectedCat, setSelectedCat] = useState("all");
  const [modal, setModal] = useState<{ title: string; icon: IoniconName; topicId?: string } | null>(null);
  const openTopicSeqRef = useRef(0);
  const [content, setContent] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [quizModal, setQuizModal] = useState<{ topicId: string; title: string; emoji: string } | null>(null);

  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    return TOPICS.filter((t) => {
      const matchCat = selectedCat === "all" || t.category === selectedCat;
      const matchQ = !q || t.title.toLowerCase().includes(q) || t.category.includes(q);
      return matchCat && matchQ;
    });
  }, [search, selectedCat]);


  const openTopic = async (title: string, _topicContext: string, icon: IoniconName = "book-outline", topicId?: string) => {
    // A fast double-tap on two different topic cards (or a topic then an
    // immediate custom search) left the earlier call's dangling onChunk
    // callback still firing after it, overwriting the now-displayed
    // flashcard with the wrong topic's content. Only the most recent call
    // is allowed to touch state from here on.
    const mySeq = ++openTopicSeqRef.current;
    setModal({ title, icon, topicId });
    setContent("");
    setStreaming(true);
    const hasQuiz = topicId && !!QUIZ_DATA[topicId] && !completedTopicIds.includes(topicId);
    if (!hasQuiz) {
      markTopicCompleted();
      if (topicId) markTopicId(topicId);
    }
    // Prompt flashcard: máximo 70 palabras → respuesta en <3 segundos
    const flashcard = `Eres un mentor de finanzas. Explica "${title}" en formato FLASHCARD — exactamente esta estructura, máximo 70 palabras en total, en español:

**${title}**
[Definición en 1 oración directa]

• [Clave 1]
• [Clave 2]
• [Clave 3]

💡 *Ejemplo:* [1 oración concreta con dato real]`;
    // A dropped connection / cold backend used to surface as an uncaught
    // "AxiosError: Network Error" red screen. Retry once, then show a
    // friendly message instead of throwing.
    for (let attempt = 0; attempt < 2; attempt++) {
      let full = "";
      try {
        await chatApi.stream(
          flashcard,
          [],
          (chunk) => { full += chunk; if (openTopicSeqRef.current === mySeq) setContent(full); },
          () => { if (openTopicSeqRef.current === mySeq) setStreaming(false); }
        );
        return;
      } catch {
        if (full) break; // partial answer already on screen — keep it
        if (attempt === 0) await new Promise((r) => setTimeout(r, 1200));
      }
    }
    if (openTopicSeqRef.current !== mySeq) return;
    setStreaming(false);
    setContent((c) => c || t("learn.flashcardError"));
  };

  const handleCustomSearch = (term?: string) => {
    const q = (term || search).trim();
    if (!q) return;
    openTopic(q, "", "search-outline");
  };

  // Opened from a category in the Aprendizaje hub → start filtered to it.
  useEffect(() => {
    if (cat && CATEGORIES.some((c) => c.id === cat)) setSelectedCat(cat);
  }, [cat]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!topicId) return;
    const topic = TOPICS.find(t => t.id === topicId);
    if (topic) openTopic(topic.title, topic.prompt, topic.icon as IoniconName);
  }, [topicId]);

  return (
    <SafeAreaView style={s.container}>

      {/* ── Aprender content ── */}
      <View style={{ flex: 1 }}>

      {/* Search — one field with "Preguntar" inside (redesign 2026-09-27:
          corporate, formal — neutral surfaces, one accent, line icons). */}
      <View style={[s.searchBar, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Ionicons name="search-outline" size={17} color={colors.textMuted} />
        <TextInput
          style={[s.searchInput, { color: colors.text }]}
          value={search}
          onChangeText={setSearch}
          placeholder={t("learn.searchPlaceholder")}
          placeholderTextColor={colors.placeholder}
          returnKeyType="search"
          onSubmitEditing={() => handleCustomSearch()}
        />
        {search.length > 0 && (
          <TouchableOpacity onPress={() => handleCustomSearch()} style={s.searchBtn} activeOpacity={0.85}>
            <Text style={s.searchBtnText}>{t("learn.ask")}</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Categories */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.catsScroll} contentContainerStyle={s.catsContent}>
        {CATEGORIES.map((c) => {
          const active = selectedCat === c.id;
          return (
            <TouchableOpacity
              key={c.id}
              style={[s.catChip, active
                ? { backgroundColor: colors.text, borderColor: colors.text }
                : { backgroundColor: colors.card, borderColor: colors.border }]}
              onPress={() => setSelectedCat(c.id)}
              activeOpacity={0.8}
            >
              <Ionicons name={c.icon} size={14} color={active ? colors.bg : colors.textSub} />
              <Text style={[s.catText, { color: active ? colors.bg : colors.textSub }]}>{c.title}</Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {/* Topics */}
      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        numColumns={2}
        contentContainerStyle={s.grid}
        columnWrapperStyle={s.gridRow}
        ListHeaderComponent={
          <View style={s.listHeader}>
            <Text style={[s.eyebrow, { color: colors.textMuted }]}>
              {CATEGORIES.find((c) => c.id === selectedCat)?.title}
            </Text>
            <Text style={[s.countText, { color: colors.textMuted }]}>
              {t("learn.topicsCount", { count: filtered.length })}
            </Text>
          </View>
        }
        ListEmptyComponent={
          search.trim().length === 0 ? (
            <View style={s.emptyState}>
              <View style={[s.emptyIcon, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Ionicons name="help-outline" size={26} color={colors.textMuted} />
              </View>
              <Text style={[s.emptyTitle, { color: colors.text }]}>{t("learn.notFoundTitle")}</Text>
              <Text style={[s.emptyDesc, { color: colors.textMuted }]}>{t("learn.notFoundDesc")}</Text>
            </View>
          ) : null
        }
        ListFooterComponent={
          <View style={{ gap: 12, marginTop: 4 }}>
            {search.trim().length >= 1 && (
              <TouchableOpacity
                onPress={() => handleCustomSearch()}
                activeOpacity={0.8}
                style={[s.aiCard, { borderColor: colors.border, backgroundColor: colors.card }]}
              >
                <View style={[s.iconBox, { backgroundColor: colors.accentLight + "14", marginBottom: 0 }]}>
                  <Ionicons name="sparkles-outline" size={19} color={colors.accentLight} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[s.aiTitle, { color: colors.text }]} numberOfLines={2}>"{search.trim()}"</Text>
                  <Text style={[s.aiSub, { color: colors.accentLight }]}>{t("learn.explainWithAI")}</Text>
                </View>
                <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
              </TouchableOpacity>
            )}

            {/* 1:1 session */}
            <TouchableOpacity
              style={[s.coachingCard, { backgroundColor: colors.card, borderColor: colors.border }]}
              onPress={() => Linking.openURL("https://calendly.com/diego-arria19/sesion-1-1-con-diego-nuvos-ai")}
              activeOpacity={0.8}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <View style={[s.iconBox, { backgroundColor: colors.accentLight + "14", marginBottom: 0 }]}>
                  <Ionicons name="calendar-outline" size={19} color={colors.accentLight} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[s.coachingCardTitle, { color: colors.text }]}>{t("learn.coachingTitle")}</Text>
                  <Text style={[s.coachingCardSub, { color: colors.textMuted }]}>{t("learn.coachingDesc")}</Text>
                </View>
              </View>
              <View style={[s.coachingBtn, { borderColor: colors.border }]}>
                <Ionicons name="time-outline" size={14} color={colors.text} />
                <Text style={[s.coachingBtnText, { color: colors.text }]}>{t("learn.coaching45min")}</Text>
              </View>
            </TouchableOpacity>
          </View>
        }
        renderItem={({ item }) => {
          const isDone = completedTopicIds.includes(item.id);
          return (
            <TouchableOpacity
              style={[s.topicCard, { backgroundColor: colors.card, borderColor: isDone ? colors.accentLight + "55" : colors.border }]}
              onPress={() => openTopic(item.title, item.prompt, item.icon, item.id)}
              activeOpacity={0.8}
            >
              <View style={s.topicTop}>
                {COMPANY_LOGOS[item.id] ? (
                  <Image source={{ uri: COMPANY_LOGOS[item.id] }} style={s.companyLogo} resizeMode="contain" />
                ) : (
                  <View style={[s.iconBox, { backgroundColor: colors.accentLight + "14" }]}>
                    <Ionicons name={item.icon} size={19} color={colors.accentLight} />
                  </View>
                )}
                {isDone && (
                  <View style={[s.doneBadge, { backgroundColor: colors.accentLight + "1f" }]}>
                    <Ionicons name="checkmark" size={12} color={colors.accentLight} />
                  </View>
                )}
              </View>
              <Text style={[s.topicTitle, { color: colors.text }]} numberOfLines={3}>{item.title}</Text>
              <Text style={[s.topicCat, { color: colors.textMuted }]} numberOfLines={1}>
                {CATEGORIES.find((c) => c.id === item.category)?.title}
              </Text>
            </TouchableOpacity>
          );
        }}
      />

      {/* Flashcard — a formal reading card: eyebrow + title header, the
          explanation as a document, one clear action. */}
      <Modal visible={!!modal} animationType="fade" transparent onRequestClose={() => !streaming && setModal(null)}>
        <View style={s.overlay}>
          <View style={[s.flashcard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={[s.flashHeader, { borderBottomColor: colors.border }]}>
              <View style={[s.iconBox, { backgroundColor: colors.accentLight + "14", marginBottom: 0 }]}>
                <Ionicons name={modal?.icon ?? "book-outline"} size={19} color={colors.accentLight} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[s.eyebrow, { color: colors.textMuted }]}>{t("learn.flashcardEyebrow")}</Text>
                <Text style={[s.flashTitle, { color: colors.text }]} numberOfLines={2}>{modal?.title}</Text>
              </View>
              <TouchableOpacity onPress={() => setModal(null)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                                style={[s.closeBtn, { backgroundColor: colors.bg, borderColor: colors.border }]}>
                <Ionicons name="close" size={16} color={colors.textSub} />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 440 }} contentContainerStyle={s.flashBody}>
              {!content ? (
                <View style={{ gap: 10, paddingVertical: 6 }}>
                  {[0.9, 0.75, 0.95, 0.6, 0.8].map((w, i) => (
                    <View key={i} style={{ height: 11, width: `${w * 100}%`, borderRadius: 6, backgroundColor: colors.border }} />
                  ))}
                  <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 6 }}>{t("learn.preparingFlashcard")}</Text>
                </View>
              ) : (
                <View>
                  <Markdown style={markdownStyles}>{content}</Markdown>
                  {streaming && <View style={{ width: 8, height: 16, backgroundColor: colors.accentLight, marginTop: 2 }} />}
                </View>
              )}
            </ScrollView>

            {!streaming && content && (
              <View style={[s.flashFooter, { borderTopColor: colors.border }]}>
                {modal?.topicId && QUIZ_DATA[modal.topicId] && !completedTopicIds.includes(modal.topicId) ? (
                  <TouchableOpacity
                    onPress={() => {
                      const m = modal;
                      setModal(null);
                      if (m?.topicId) setQuizModal({ topicId: m.topicId, title: m.title, emoji: m.icon ?? "book-outline" });
                    }}
                    style={[s.primaryBtn, { backgroundColor: colors.accent }]} activeOpacity={0.85}>
                    <Ionicons name="checkbox-outline" size={17} color="#fff" />
                    <Text style={s.primaryBtnText}>{t("learn.quizCta")}</Text>
                  </TouchableOpacity>
                ) : (
                  <TouchableOpacity onPress={() => setModal(null)} style={[s.primaryBtn, { backgroundColor: colors.accent }]} activeOpacity={0.85}>
                    <Text style={s.primaryBtnText}>{t("learn.understood")}</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}
          </View>
        </View>
      </Modal>

      </View>

      {/* Quiz Modal */}
      {quizModal && (
        <QuizModal
          visible={!!quizModal}
          topicId={quizModal.topicId}
          topicTitle={quizModal.title}
          topicEmoji={quizModal.emoji}
          onPass={() => {
            markTopicCompleted();
            markTopicId(quizModal.topicId);
            setQuizModal(null);
          }}
          onClose={() => setQuizModal(null)}
        />
      )}

      {/* Milestone celebration — still fires on its own (real premium-day/
          msg-reset rewards), independent of the streak banner UI that used
          to live on this screen and has since been removed. */}
      <StreakMilestoneModal
        milestone={pendingMilestone ?? null}
        onClaim={handleClaimMilestone}
        claiming={claiming}
        successMessage={claimSuccess}
      />

    </SafeAreaView>
  );
}

// ─── Styles ────────────────────────────────────────────────────────────────

function makeStyles(c: Colors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.bg },

    // Streak banner
    streakBanner: {
      flexDirection: "row" as const, alignItems: "center" as const, justifyContent: "space-between" as const,
      marginHorizontal: 14, marginTop: 10, marginBottom: 6,
      borderRadius: 14, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 10,
    },
    streakLeft: { flexDirection: "row" as const, alignItems: "center" as const, gap: 10 },
    streakFire: { fontSize: 24 },
    streakNum: { fontSize: 15, fontFamily: "DMSans_800ExtraBold" },
    streakSub: { fontSize: 11, marginTop: 1 },
    streakGames: { flexDirection: "row" as const, gap: 8 },
    gameBtn: {
      flexDirection: "row" as const, alignItems: "center" as const, gap: 4,
      borderWidth: 1, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 5,
    },
    gameBtnText: { fontSize: 11, fontFamily: "DMSans_700Bold" },

    // Search
    searchBar: {
      flexDirection: "row", alignItems: "center", gap: 10,
      marginHorizontal: 16, marginTop: 14, marginBottom: 12, height: 48,
      borderRadius: 24, borderWidth: 1, paddingLeft: 16, paddingRight: 6,
    },
    searchInput: { flex: 1, fontSize: 14.5, paddingVertical: 0 },
    searchBtn: { backgroundColor: c.accent, borderRadius: 18, paddingHorizontal: 14, height: 36, justifyContent: "center" },
    searchBtnText: { color: "white", fontSize: 13, fontFamily: "DMSans_700Bold" },

    // Categories
    catsScroll: { flexShrink: 0 },
    catsContent: { paddingHorizontal: 16, gap: 8, flexDirection: "row", paddingBottom: 6 },
    catChip: {
      flexDirection: "row", alignItems: "center", gap: 6,
      borderRadius: 18, borderWidth: 1, paddingHorizontal: 14, height: 36, flexShrink: 0,
    },
    catChipActive: {},
    catText: { fontSize: 13, fontFamily: "DMSans_600SemiBold" },

    // Topic grid
    listHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", paddingHorizontal: 4, paddingTop: 10, paddingBottom: 12 },
    eyebrow: { fontSize: 11, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 1.2 },
    countText: { fontSize: 12, fontFamily: "DMSans_600SemiBold" },
    grid: { paddingHorizontal: 12, paddingBottom: 40 },
    gridRow: { gap: 10 },
    topicCard: { flex: 1, borderRadius: 18, borderWidth: 1, padding: 16, marginBottom: 10, minHeight: 138 },
    topicTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 14 },
    iconBox: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" },
    doneBadge: { width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center" },
    topicEmoji: { fontSize: 26, marginBottom: 8 },
    companyLogo: { width: 40, height: 40, borderRadius: 10 },
    topicTitle: { fontSize: 14.5, fontFamily: "DMSans_700Bold", letterSpacing: -0.2, lineHeight: 19, flex: 1 },
    topicCatPill: {},
    topicCat: { fontSize: 11, fontFamily: "DMSans_600SemiBold", marginTop: 10, textTransform: "uppercase", letterSpacing: 0.6 },
    aiCard: { flexDirection: "row", alignItems: "center", gap: 12, borderRadius: 18, borderWidth: 1, padding: 16, marginHorizontal: 4 },
    aiTitle: { fontSize: 14.5, fontFamily: "DMSans_700Bold" },
    aiSub: { fontSize: 12.5, fontFamily: "DMSans_600SemiBold", marginTop: 2 },

    // 1:1 coaching
    coachingCard: { borderRadius: 18, borderWidth: 1, padding: 16, marginHorizontal: 4, marginBottom: 24, gap: 14 },
    coachingIconBox: {},
    coachingCardTitle: { fontSize: 14.5, fontFamily: "DMSans_700Bold", marginBottom: 3 },
    coachingCardSub: { fontSize: 12.5, lineHeight: 18 },
    coachingReservarBtn: {},
    coachingReservarText: {},
    coachingBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderWidth: 1, borderRadius: 14, paddingVertical: 11 },
    coachingBtnText: { fontSize: 13.5, fontFamily: "DMSans_700Bold" },

    // Empty
    emptyState: { alignItems: "center", paddingTop: 48, paddingHorizontal: 32 },
    emptyIcon: { width: 56, height: 56, borderRadius: 18, borderWidth: 1, alignItems: "center", justifyContent: "center", marginBottom: 14 },
    emptyTitle: { fontSize: 16, fontFamily: "DMSans_700Bold", marginBottom: 6, letterSpacing: -0.2 },
    emptyDesc: { fontSize: 13, textAlign: "center", lineHeight: 20 },

    // Flashcard
    overlay: { flex: 1, backgroundColor: "rgba(4,8,16,0.72)", alignItems: "center", justifyContent: "center", padding: 20 },
    flashcard: { width: "100%", maxWidth: 440, borderRadius: 22, overflow: "hidden", borderWidth: 1 },
    flashHeader: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 20, paddingVertical: 16, borderBottomWidth: StyleSheet.hairlineWidth },
    flashTitle: { fontSize: 18, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.3, marginTop: 2 },
    closeBtn: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, alignItems: "center", justifyContent: "center" },
    flashBody: { paddingHorizontal: 20, paddingVertical: 18 },
    flashFooter: { paddingHorizontal: 20, paddingVertical: 16, borderTopWidth: StyleSheet.hairlineWidth },
    primaryBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderRadius: 14, paddingVertical: 14 },
    primaryBtnText: { color: "#fff", fontSize: 14.5, fontFamily: "DMSans_700Bold" },

    // Learn modal
    modalContainer: { flex: 1 },
    modalHeader: {
      flexDirection: "row", alignItems: "center", justifyContent: "space-between",
      paddingHorizontal: 16, paddingVertical: 13,
      borderBottomWidth: StyleSheet.hairlineWidth,
    },
    modalTitle: { fontSize: 16, fontFamily: "DMSans_700Bold", flex: 1, textAlign: "center", letterSpacing: -0.2 },
    modalContent: { padding: 20, paddingBottom: 48 },
    loadingState: { alignItems: "center", paddingTop: 72, gap: 16 },
    loadingText: { fontSize: 14 },
    // Sub-tab bar
    subTabBar:   { paddingHorizontal: 16, paddingVertical: 10 },
    subTabInner: { flexDirection: "row" as const, borderRadius: 14, padding: 3, gap: 2 },
    subTab: {
      flex: 1, flexDirection: "row" as const, alignItems: "center" as const,
      justifyContent: "center" as const, gap: 5, paddingVertical: 8, borderRadius: 11,
    },
    subTabActive: {},
    subTabText:   { fontSize: 13, fontFamily: "DMSans_600SemiBold" },
    // Investor cards
    invCard: {
      flexDirection: "row" as const, alignItems: "center" as const,
      gap: 12, padding: 14, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth,
    },
    invAvatar: {
      width: 46, height: 46, borderRadius: 23,
      alignItems: "center" as const, justifyContent: "center" as const,
    },
    invAvatarText: { fontSize: 22 },
    invName:       { fontSize: 15, fontFamily: "DMSans_700Bold" },
    invFund:       { fontSize: 12, marginTop: 1 },
    invStylePill: {
      alignSelf: "flex-start" as const, marginTop: 4,
      paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6,
    },
    invStyleText:  { fontSize: 10, fontFamily: "DMSans_600SemiBold" },
  });
}

function makeMarkdownStyles(c: Colors) {
  return {
    body: { color: c.textSub, fontSize: 15, lineHeight: 24 },
    heading1: { color: c.text, fontSize: 19, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.3, marginTop: 4, marginBottom: 10 },
    heading2: { color: c.text, fontSize: 16.5, fontFamily: "DMSans_700Bold", letterSpacing: -0.2, marginTop: 14, marginBottom: 6 },
    heading3: { color: c.textMuted, fontSize: 11.5, fontFamily: "DMSans_700Bold", letterSpacing: 1, textTransform: "uppercase" as const, marginTop: 12, marginBottom: 6 },
    paragraph: { marginTop: 0, marginBottom: 10 },
    strong: { color: c.text, fontFamily: "DMSans_700Bold" },
    em: { color: c.text, fontStyle: "italic" as const },
    bullet_list: { marginVertical: 4 },
    ordered_list: { marginVertical: 4 },
    list_item: { color: c.textSub, fontSize: 15, lineHeight: 23, marginVertical: 3 },
    bullet_list_icon: { color: c.accentLight, fontSize: 16, lineHeight: 23, marginRight: 8 },
    code_inline: { backgroundColor: c.bgRaised ?? c.card, color: c.text, borderRadius: 5, paddingHorizontal: 5, fontSize: 13, fontFamily: "DMSans_600SemiBold" },
    fence: { backgroundColor: c.bgRaised ?? c.card, borderRadius: 12, padding: 14, marginVertical: 8, borderWidth: 1, borderColor: c.border },
    code_block: { color: c.text, fontSize: 13, fontFamily: "monospace" as const },
    blockquote: { borderLeftWidth: 3, borderLeftColor: c.accentLight, backgroundColor: c.bgRaised ?? c.card, paddingLeft: 12, paddingVertical: 8, marginVertical: 8, borderRadius: 4 },
    table: { borderWidth: 1, borderColor: c.border, borderRadius: 10, marginVertical: 8, overflow: "hidden" as const },
    thead: { backgroundColor: c.bgRaised ?? c.card },
    th: { color: c.text, fontFamily: "DMSans_700Bold", padding: 9, fontSize: 12, letterSpacing: 0.4 },
    td: { color: c.textSub, padding: 9, fontSize: 13, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border },
    hr: { borderColor: c.border, marginVertical: 14 },
    link: { color: c.accentLight, textDecorationLine: "underline" as const },
  };
}
