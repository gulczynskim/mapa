// Prototype dashboard. Boundaries exist for powiat/gmina/podregion (levels/
// age groups/measures are modeled per-variable in variables.js and the UI
// enables/disables accordingly); each variable's data is only fetched at
// ONE of those levels, so the map swaps its boundary layer whenever the
// selected variable's level differs from what's currently rendered.
const BOUNDARY_FILES = {
  powiat: "data/powiaty.json",
  gmina: "data/gminy.json",
  podregion: "data/podregiony.json",
  wojewodztwo: "data/wojewodztwa.json",
};

// Level labels independent of any one variable's own `levels` metadata --
// needed by the unit-overview search (data/jednostkiOverview below), which
// searches across all four levels at once rather than whichever one the
// map's currently-selected variable happens to use.
const LEVEL_LABELS = { powiat: "Powiat", gmina: "Gmina", podregion: "Podregion", wojewodztwo: "Województwo" };

// Every variable's own `levels` entries (variables.js) carry a `label` baked
// in at data-authoring time ({key:"powiat", label:"Powiat"}) that's always
// IDENTICAL to LEVEL_LABELS[key] -- confirmed true for all 37 variables, not
// enforced by the data shape itself. That duplication means a variable's own
// `.levels[i].label` is stale Polish text no language switch ever touches,
// unlike LEVEL_LABELS itself (mutated in place by applyFixedLabelsLanguage).
// Every DISPLAY use of a variable's levels should route through this rather
// than reading `.label` directly, so it always reflects the current
// language -- structural uses (`.key`, `.length`) are unaffected either way.
function localizedLevels(levels) {
  return levels.map((o) => ({ key: o.key, label: LEVEL_LABELS[o.key] }));
}

// Single anchor hex per hue, shared by every place that grades a hue toward
// white at an arbitrary bucket count (shadesTowardWhite below) -- the
// quantile color scale (see QUANTILE_BUCKETS) uses these directly instead of
// the fixed-length SEQUENTIAL_STEPS_*/DIVERGING_STEPS arrays below, since it
// always needs exactly 7 buckets regardless of view.
const RED_HUE = "#e34948";
const BLUE_HUE = "#2a78d6";
const NEUTRAL_HUE = "#332f1f";

// 8 buckets for magnitude views (per user request for finer resolution than
// the earlier 6) -- evenly spaced steps from the validated blue ramp.
// Kept as the "Mężczyźni" hue -- see SEQUENTIAL_STEPS_RED below, its "Kobiety"
// counterpart. Same blue/red pair as the diverging scale's two poles, so a
// county's color means the same sex whether you're looking at a sequential
// or a diverging view.
const SEQUENTIAL_STEPS_BLUE = ["#cde2fb", "#9ec5f4", "#6da7ec", "#3987e5", "#256abf", "#1c5cab", "#184f95", "#0d366b"];
// Built the same way the diverging red pole already was (color-mix in oklch
// from the same #e34948 anchor) rather than hand-picked hex, so it's the
// same hue family as DIVERGING_STEPS' red end -- "more women = darker red"
// reads as the same red whether the view is Kobiety or Proporcja/Różnica.
const SEQUENTIAL_STEPS_RED = [
  "color-mix(in oklch, #e34948 10%, #ffffff)",
  "color-mix(in oklch, #e34948 25%, #ffffff)",
  "color-mix(in oklch, #e34948 40%, #ffffff)",
  "color-mix(in oklch, #e34948 58%, #ffffff)",
  "color-mix(in oklch, #e34948 75%, #ffffff)",
  "color-mix(in oklch, #e34948 90%, #ffffff)",
  "#e34948",
  "color-mix(in oklch, #e34948 82%, #000000)",
];
// "Ogółem" isn't sex-specific, so it deliberately does NOT use either the
// red or blue hue -- reusing one of those would visually claim the map is
// about one sex when it's the combined total.
const SEQUENTIAL_STEPS_NEUTRAL = ["#e4e2da", "#cac7ba", "#b1ad9c", "#98937e", "#7c775f", "#645f49", "#4c4834", "#332f1f"];
// Diverging: center is WHITE (no difference), poles are the blue/red pair.
// 7 buckets (3 per arm + center) -- a diverging scale needs an odd count so
// white stays exactly at the center. Grey (MISSING_COLOR) is reserved
// exclusively for missing data so it's never confused with "no difference
// between sexes".
const DIVERGING_STEPS = [
  "#2a78d6",
  "color-mix(in oklch, #2a78d6 63%, #ffffff)",
  "color-mix(in oklch, #2a78d6 30%, #ffffff)",
  "#ffffff",
  "color-mix(in oklch, #e34948 30%, #ffffff)",
  "color-mix(in oklch, #e34948 63%, #ffffff)",
  "#e34948",
];
const MISSING_COLOR = "#d9d8d2";
// Region borders -- grey rather than white so they stay visible even where
// the fill itself is white (the diverging palette's own center color, see
// DIVERGING_STEPS above) or MISSING_COLOR's own pale grey-beige. Used for
// every rendered boundary layer AND the exported PNG/SVG's polygon stroke,
// so the two stay visually consistent.
const BORDER_COLOR = "#9a9a9a";
// A single fixed weight/opacity looked "dirty" at powiat/gmina (2479 gmina
// polygons means a LOT of grey ink per unit area at the same weight a
// 16-feature wojewodztwo layer uses) -- thinned and lightened for the two
// dense levels, while podregion/wojewodztwo (few, large regions, borders
// were never the problem there) get a bolder, fully solid line instead so
// the map doesn't read as flat at the coarse end just because the fine end
// got quieter. Same {weight, opacity} shape as Leaflet's own path options,
// used directly in style callbacks below; the SVG export path reads it too
// (stroke-width/stroke-opacity) so exported images match what's on screen.
const BORDER_STYLES = {
  powiat: { weight: 0.15, opacity: 0.5 },
  gmina: { weight: 0.15, opacity: 0.5 },
  podregion: { weight: 0.6, opacity: 1 },
  wojewodztwo: { weight: 0.6, opacity: 1 },
};
function borderStyleFor(level) {
  return BORDER_STYLES[level] ?? { weight: 0.3, opacity: 1 };
}

// "Różnica" = kobiety - mężczyźni. Kept as a fixed, mechanical convention --
// NOT a built-in judgment about which sex is disadvantaged, since that
// depends on the variable (e.g. higher female unemployment is a disadvantage,
// but a higher female share of liceum graduates isn't inherently one).
// Each view optionally overrides "unit" (falls back to the variable's own
// unit, e.g. "%") and "decimals" (display precision) -- lets ratio/share
// views render sensibly (2 decimals, no unit for a bare ratio; 1 decimal
// with a hardcoded "%" for a share) without scattering view-specific
// checks through the formatting code.
// sexColor picks which sequential ramp a view renders with (see
// SEQUENTIAL_STEPS_RED/BLUE/NEUTRAL above) -- "k" is always red, "m" is
// always blue, regardless of variable, so the same hue always means the
// same sex across every variable on the site. Diverging views encode both
// sexes in one scale instead (see reverseDiverging below).
// null (missing data) silently coerces to 0 in JS arithmetic (null - 5 ===
// -5, null / 5 === 0, 5 / null === Infinity) -- every view below that
// combines k and m has to guard against that explicitly, or a county
// missing just ONE of the two would render (and feed the color domain and
// legend) as if the missing side were a real zero instead of "brak danych".
function bothOrNull(a, b, fn) {
  return a === null || b === null ? null : fn(a, b);
}

// csvSlug: ASCII snake_case header name for this view's optional CSV export
// column (see downloadCsv/buildDownloadPanel) -- "widok_"-prefixed so a
// checked "Kobiety"/"Mężczyźni"/"Ogółem" Widok column can never collide with
// the CSV's own always-present kobiety/mezczyzni/ogolem base columns.
const VIEWS = {
  women: { label: "Kobiety", kind: "sequential", pick: (d) => d.k, decimals: 1, sexColor: "k", csvSlug: "widok_kobiety" },
  men: { label: "Mężczyźni", kind: "sequential", pick: (d) => d.m, decimals: 1, sexColor: "m", csvSlug: "widok_mezczyzni" },
  total: { label: "Ogółem", kind: "sequential", pick: (d) => d.t, decimals: 1, csvSlug: "widok_ogolem" },
  diff: { label: "Różnica (K - M)", kind: "diverging", pick: (d) => bothOrNull(d.k, d.m, (k, m) => k - m), center: 0, decimals: 1, csvSlug: "widok_roznica_k_m" },
  // logScale: a ratio can never go negative, and 2x / 0.5x are equally far
  // from "equal" multiplicatively -- linear spread around center=1 would
  // let the color scale (and any tick derived from it) drift negative,
  // which is meaningless for a ratio. Symmetrize in log space instead.
  ratio: { label: "Proporcja (K / M)", kind: "diverging", pick: (d) => bothOrNull(d.k, d.m, (k, m) => k / m), center: 1, logScale: true, decimals: 2, unit: "", csvSlug: "widok_proporcja_k_m" },
  // reverseDiverging: DIVERGING_STEPS always runs blue(low)->red(high) by
  // raw position. That's correct for "diff" (K-M > 0 means more women =
  // red, natural ordering) and "ratio" (K/M > 1 also means more women =
  // red), but M/K > 1 means more MEN -- which should be blue, not red. Flip
  // which end of the ramp gets used so a county where men dominate is
  // always blue here too, never red just because the raw ratio is "high".
  ratioInverse: { label: "Proporcja (M / K)", kind: "diverging", pick: (d) => bothOrNull(d.m, d.k, (m, k) => m / k), center: 1, logScale: true, decimals: 2, unit: "", reverseDiverging: true, csvSlug: "widok_proporcja_m_k" },
  // Useful for compositional data (e.g. share of women among elected
  // officials or students) where the natural "total" is a headcount, not a
  // percentage -- these compute the share directly from k/m regardless of
  // what the variable's own unit is.
  shareWomen: { label: "% kobiet", kind: "sequential", pick: (d) => bothOrNull(d.k, d.m, (k, m) => (k / (k + m)) * 100), decimals: 1, unit: "%", sexColor: "k", csvSlug: "widok_pct_kobiet" },
  shareMen: { label: "% mężczyzn", kind: "sequential", pick: (d) => bothOrNull(d.m, d.k, (m, k) => (m / (m + k)) * 100), decimals: 1, unit: "%", sexColor: "m", csvSlug: "widok_pct_mezczyzn" },
};

const POLAND_BOUNDS = L.latLngBounds([48.9, 13.8], [55.0, 24.2]);

const COLOR_SCALES = { linear: "Liniowa (równe przedziały)", log: "Logarytmiczna", quantile: "Kwantyle" };
// The quantile scale always has exactly 7 buckets, regardless of view --
// unlike linear/log (which reuse whichever fixed SEQUENTIAL_STEPS_*/
// DIVERGING_STEPS array the view calls for, 8 or 7 entries respectively),
// quantile boundaries are data-driven per variable, so a fixed bucket count
// keeps "how many colors on the legend" consistent across every variable
// instead of varying with which kind of view happens to be selected.
const QUANTILE_BUCKETS = 7;
// Precomputed once at module load, keyed by hue -- paletteFor()'s two
// sequential-shaped quantile branches run inside colorFor(), which is
// called once per rendered polygon (up to ~2479 at gmina level) on every
// redraw/hover/click. shadesTowardWhite(hue, QUANTILE_BUCKETS) is a pure
// function of these two always-fixed inputs, so building its 7-entry array
// fresh on every one of those calls was pure waste -- three arrays, built
// once, cover every possible hue paletteFor can ask for.
const QUANTILE_STEPS_BY_HUE = {
  [RED_HUE]: shadesTowardWhite(RED_HUE, QUANTILE_BUCKETS),
  [BLUE_HUE]: shadesTowardWhite(BLUE_HUE, QUANTILE_BUCKETS),
  [NEUTRAL_HUE]: shadesTowardWhite(NEUTRAL_HUE, QUANTILE_BUCKETS),
};
// "year": domain from the currently-shown year only. "all": domain pooled
// across every year (for the current variable/level/ageGroup/measure/view),
// so scrubbing the year slider recolors polygons without renormalizing the
// scale itself -- see currentDomain() below for when each reads better.
const SCALE_SCOPES = { year: "Dla danego roku", all: "Wspólna dla wszystkich lat" };

// ?lang= takes precedence over a remembered choice, so a shared "?lang=en"
// link always opens in English regardless of what's in the visitor's own
// localStorage -- localStorage is only consulted when the URL is silent on
// the question. Neither present -> Polish, the site's default language.
function initialLang() {
  const fromUrl = new URLSearchParams(location.search).get("lang");
  if (fromUrl === "en" || fromUrl === "pl") return fromUrl;
  const stored = localStorage.getItem("lang");
  return stored === "en" ? "en" : "pl";
}

let state = {
  variable: "e8_matematyka",
  view: "diff",
  year: null, // set to the most recent available year once data is loaded (see syncYearSlider)
  level: "powiat",
  ageGroup: "default",
  measure: "mean",
  colorScale: "linear",
  colorScaleScope: "year",
  lang: initialLang(),
};

// --- Language (i18n) ---
// Rather than threading a lang parameter through the ~40+ existing call
// sites that already read VARIABLE_META[state.variable].label/.meaning/etc,
// TOPICS[t], VIEWS[k].label, LEVEL_LABELS[level], COLOR_SCALES[key] and so
// on, applyLanguage() MUTATES those objects' string fields IN PLACE on
// every toggle -- every one of those call sites keeps working completely
// unchanged, since the object identities never change, only their string
// contents do. VARIABLE_META/TOPICS specifically need a snapshot of their
// untouched Polish originals (taken once, before the first mutation) to
// restore from, since variables.en.js/TOPICS_EN are deliberately allowed to
// be incomplete (a future variable added without its EN translation yet
// should fall back to Polish, not show "undefined"). VIEWS/LEVEL_LABELS/
// EXPORT_LEVEL_LABEL_PLURAL/COLOR_SCALES/SCALE_SCOPES don't need that
// fallback dance -- they're small fixed enums where I own both language's
// full content directly in STRINGS, so both directions just re-read from
// STRINGS.pl/STRINGS.en with no snapshot involved.
function t(key, ...args) {
  const table = STRINGS[state.lang] && key in STRINGS[state.lang] ? STRINGS[state.lang] : STRINGS.pl;
  const entry = table[key];
  return typeof entry === "function" ? entry(...args) : entry;
}

const VIEW_LABEL_KEYS = { women: "view_women", men: "view_men", total: "view_total", diff: "view_diff", ratio: "view_ratio", ratioInverse: "view_ratio_inverse", shareWomen: "view_share_women", shareMen: "view_share_men" };
// CSV column header for each view's optional export column (VIEWS[k].csvSlug
// below) -- kept ASCII/snake_case in both languages (identifiers for
// spreadsheet/script consumption, not prose), but still translated so an
// English CSV export doesn't have a lone "widok_kobiety" column header sitting
// in an otherwise-English header row.
const VIEW_CSV_SLUG_PL = { women: "widok_kobiety", men: "widok_mezczyzni", total: "widok_ogolem", diff: "widok_roznica_k_m", ratio: "widok_proporcja_k_m", ratioInverse: "widok_proporcja_m_k", shareWomen: "widok_pct_kobiet", shareMen: "widok_pct_mezczyzn" };
const VIEW_CSV_SLUG_EN = { women: "view_women", men: "view_men", total: "view_total", diff: "view_diff_w_m", ratio: "view_ratio_w_m", ratioInverse: "view_ratio_m_w", shareWomen: "view_pct_women", shareMen: "view_pct_men" };
const LEVEL_LABEL_KEYS = { powiat: "level_powiat", gmina: "level_gmina", podregion: "level_podregion", wojewodztwo: "level_wojewodztwo" };
const LEVEL_LABEL_PLURAL_KEYS = { powiat: "level_powiat_plural", gmina: "level_gmina_plural", podregion: "level_podregion_plural", wojewodztwo: "level_wojewodztwo_plural" };
const COLOR_SCALE_KEYS = { linear: "scale_linear", log: "scale_log", quantile: "scale_quantile" };
const SCALE_SCOPE_KEYS = { year: "scope_year", all: "scope_all" };

let VARIABLE_META_PL_SNAPSHOT = null;
function snapshotVariableMetaPl() {
  const snap = {};
  for (const key in VARIABLE_META) {
    const v = VARIABLE_META[key];
    snap[key] = {
      label: v.label, meaning: v.meaning, source: v.source, accessNote: v.accessNote,
      unit: v.unit, agegroupLabel: v.agegroupLabel,
      ageGroups: v.ageGroups.map((o) => ({ label: o.label, unit: o.unit })),
      measures: v.measures.map((o) => ({ label: o.label, unit: o.unit })),
    };
  }
  return snap;
}

// Applies `lang` to one option-list field (ageGroups or measures): an
// override entry is either a plain string (label only, unit inherited from
// the Polish snapshot's own unit for that option) or `{label, unit}`
// (overrides both) -- see variables.en.js's own header comment for why.
function applyOptionListLanguage(options, plOptions, overrideMap) {
  options.forEach((o, i) => {
    const ov = overrideMap && overrideMap[o.key];
    const plOpt = plOptions[i];
    if (typeof ov === "string") { o.label = ov; o.unit = plOpt.unit; }
    else if (ov) { o.label = ov.label; o.unit = ov.unit ?? plOpt.unit; }
    else { o.label = plOpt.label; o.unit = plOpt.unit; }
  });
}

function applyVariableMetaLanguage(lang) {
  if (!VARIABLE_META_PL_SNAPSHOT) VARIABLE_META_PL_SNAPSHOT = snapshotVariableMetaPl();
  for (const key in VARIABLE_META) {
    const v = VARIABLE_META[key];
    const pl = VARIABLE_META_PL_SNAPSHOT[key];
    const override = lang === "en" ? VARIABLE_META_EN[key] : null;
    v.label = override?.label ?? pl.label;
    v.meaning = override?.meaning ?? pl.meaning;
    v.source = override?.source ?? pl.source;
    v.accessNote = override?.accessNote ?? pl.accessNote;
    v.unit = override?.unit ?? pl.unit;
    v.agegroupLabel = override?.agegroupLabel ?? pl.agegroupLabel;
    applyOptionListLanguage(v.ageGroups, pl.ageGroups, override?.ageGroups);
    applyOptionListLanguage(v.measures, pl.measures, override?.measures);
  }
}

let TOPICS_PL_SNAPSHOT = null;
function applyTopicsLanguage(lang) {
  if (!TOPICS_PL_SNAPSHOT) TOPICS_PL_SNAPSHOT = { ...TOPICS };
  for (const key in TOPICS) TOPICS[key] = lang === "en" ? (TOPICS_EN[key] ?? TOPICS_PL_SNAPSHOT[key]) : TOPICS_PL_SNAPSHOT[key];
}

// VIEWS/LEVEL_LABELS/EXPORT_LEVEL_LABEL_PLURAL/COLOR_SCALES/SCALE_SCOPES are
// all defined further down in this file (as `const`), but that's fine --
// this function is only ever CALLED later (from init()/the toggle handler),
// well after every one of those has already been assigned, regardless of
// where its own declaration happens to sit in the file.
function applyFixedLabelsLanguage(lang) {
  for (const key in VIEWS) {
    VIEWS[key].label = STRINGS[lang][VIEW_LABEL_KEYS[key]];
    VIEWS[key].csvSlug = (lang === "en" ? VIEW_CSV_SLUG_EN : VIEW_CSV_SLUG_PL)[key];
  }
  for (const key in LEVEL_LABELS) LEVEL_LABELS[key] = STRINGS[lang][LEVEL_LABEL_KEYS[key]];
  for (const key in EXPORT_LEVEL_LABEL_PLURAL) EXPORT_LEVEL_LABEL_PLURAL[key] = STRINGS[lang][LEVEL_LABEL_PLURAL_KEYS[key]];
  for (const key in COLOR_SCALES) COLOR_SCALES[key] = STRINGS[lang][COLOR_SCALE_KEYS[key]];
  for (const key in SCALE_SCOPES) SCALE_SCOPES[key] = STRINGS[lang][SCALE_SCOPE_KEYS[key]];
}

// Fills every [data-i18n]/[data-i18n-placeholder] node in the static HTML
// shell (index.html) from the current language, plus the handful of
// document-level fields (title, meta tags) that don't have a DOM node of
// their own to tag.
function applyStaticStrings() {
  document.title = t("page_title");
  document.querySelector('meta[name="description"]')?.setAttribute("content", t("meta_description"));
  document.querySelector('meta[property="og:title"]')?.setAttribute("content", t("page_title"));
  document.querySelector('meta[property="og:description"]')?.setAttribute("content", t("meta_description"));
  document.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => { el.placeholder = t(el.dataset.i18nPlaceholder); });
}

// Every variable defaults to showing the gender GAP (Różnica K-M) first
// rather than a raw total -- that's the map's whole reason for existing.
// Two named exceptions, both by user request rather than the general rule:
// Polityka (political representation) opens on "% kobiet" -- the share of
// women among officials/candidates is a more immediately legible starting
// point there than a raw headcount difference. Uczelnie (students/
// graduates) opens on "% mężczyzn" instead -- men's share of higher
// education is the more notable gap for this one.
function defaultView(variable) {
  if (VARIABLE_META[variable].sexScope === "women") return "women";
  if (variable === "uczelnie") return "shareMen";
  // KRS is a Rynek pracy variable but reads like a Polityka one: the raw
  // k-m gap in owner headcounts just tracks how big a county's economy is
  // (Warszawa alone is -45 842), where the share of women among owners is
  // the comparable number across all 380.
  if (variable === "krs_wlasciciele" || variable === "krs_zarzady") return "shareWomen";
  return VARIABLE_META[variable].topic === "polityka" ? "shareWomen" : "diff";
}

// The color scale domain is always established within the current variable
// + level + ageGroup + measure + view (e.g. men's life expectancy at birth
// never shares a scale with men's at 60, or with women's, or with the
// difference view -- currentDomain()/valueFor() already key on all of
// those). colorScaleScope only controls a further axis on top of that: does
// the domain also pool across every year, or just the one currently shown.
// Defaults per variable via fixedScaleAcrossYears (see currentDomain), but
// stays user-overridable via the Zakres skali buttons.
function defaultColorScaleScope(variable) {
  return VARIABLE_META[variable].fixedScaleAcrossYears ? "all" : "year";
}

let loadedData = {}; // variable -> {teryt: {year: {"<ageGroup>__<measure>": {t,m,k}}}}
let loadedBoundaries = {}; // level -> GeoJSON, fetched lazily and cached
let currentLevel = null; // level actually rendered on the map right now
let geoLayer = null;
let map = null;
let attributionControl = null;
let currentSourceAttribution = null;
let currentCreditAttribution = null;
let resetViewBtn = null;
let terytToLayer = {};
let terytToName = {};
// Names for TERYT codes with 1998 election data but no boundary geometry --
// the 11 pre-2002 Warszawa dzielnica-gminy (dissolved into unified Warszawa
// 2002-10-27, see gender_inequality_map_project memory's "Reconstructing the
// other 11 pre-2002 Warsaw gmina" note -- deliberately not given map
// polygons). Kept OUT of terytToName itself since that map is assumed
// throughout to have a matching terytToLayer entry (search results jump to
// `terytToLayer[teryt]`, which would be undefined here and throw). Sourced
// directly from the project's own 1998 PKW candidate list
// (`1998-kand-rady.xlsx`, `Jednostka` column, Szczebel "GP"/"GW"), the same
// source `GMINA_REMAP_6DIGIT` in etl/pkw_prepare_merge.py was built from --
// confirmed 2026-07-31.
const ORPHAN_TERYT_NAMES = {
  143101: "Warszawa-Bemowo",
  143102: "Warszawa-Białołęka",
  143103: "Warszawa-Bielany",
  143104: "Warszawa-Centrum",
  143112: "Warszawa-Rembertów",
  143113: "Warszawa-Targówek",
  143114: "Warszawa-Ursus",
  143115: "Warszawa-Ursynów",
  143116: "Warszawa-Wawer",
  143117: "Warszawa-Wilanów",
  143118: "Warszawa-Włochy",
};

// Display name for a teryt that isn't guaranteed to have a map polygon --
// CSV export deliberately includes every historical data row regardless of
// current geometry (e.g. these pre-2002 Warszawa boroughs), per standing
// project convention of never dropping unmatched/unmappable units from
// historical data work. Rankings and the correlation tool, by contrast, are
// map-linked views and filter these out entirely instead (see their own
// `teryt in terytToName` guards) rather than using this fallback.
function nameForOrphanableTeryt(teryt) {
  return terytToName[teryt] || ORPHAN_TERYT_NAMES[teryt] || teryt;
}
let nameCounts = {}; // name -> how many teryts share it, precomputed per level (see renderBoundaries)
let lastDomain = [];
// "Sprawdź gminę / ..." panel state -- null until a unit is picked from that
// panel's own search (see buildUnitOverviewSearch). topicData caches each
// expanded topic's per-variable rows (see ensureTopicLoaded) so switching
// tabs or the trend widok selector re-renders instead of re-fetching.
let unitOverviewState = null;
// Cross-level {teryt, level, name} index for that same search box -- built
// lazily (not on page load) since it needs all four boundary files, tens of
// MB combined, and this panel is opt-in. Cached as a PROMISE (not the
// resulting array) so two fast keystrokes before the first fetch resolves
// don't kick off the fetch twice.
let unitOverviewIndexPromise = null;
// {level: {name: count}} for unitOverviewDisplayName's same-name-within-a-
// level disambiguation -- kept separate from the map's own `nameCounts`
// above, which only ever reflects whichever ONE level is currently
// rendered and would give wrong counts for the other three.
let unitOverviewNameCounts = null;
// Whatever runCorrelation() last successfully plotted -- null if nothing
// has been compared yet, or the last attempt was a level mismatch. Export
// (SVG/PNG) reuses this instead of recomputing points, so what gets
// exported always exactly matches what's on screen.
let lastCorrResult = null;
// Touch devices have no mouseout -- a tap's highlight has to be undone
// manually by the NEXT tap (or by the map-level click-to-reset handler
// below), rather than by the mouse leaving the polygon. Tracks whichever
// layer a tap (not a mouseover) most recently highlighted.
let tapHighlightedLayer = null;

// Gmina-only (see applyGminaHistoricalOverrides): the only two gmina splits
// in the site's data range (both 2025-01-01) need their pre-split shape
// restored for earlier years, or the newer piece renders as a "no data"
// hole even though its area's value is already correctly included in the
// parent's historical figure. gminyOverrides is fetched lazily (tiny file,
// only ever needed at gmina level) and cached; appliedGminaOverrides tracks
// which ones are CURRENTLY swapped in, so repeated updateAll() calls (e.g.
// every year-slider tick) only touch layers when the state actually flips.
let gminyOverrides = null;
let appliedGminaOverrides = {}; // parentTeryt -> {originalParentLayer, hiddenChildLayers: {teryt: layer}}

// Powiat-only (see applyPowiatHistoricalOverrides) -- same lazy-fetch/cache
// pattern as gminyOverrides above, but a different, more general schema:
// powiat-level events aren't all a simple monotonic "before/after" cutover
// (Wałbrzych's 2003-2012 absorption is a genuine WINDOW, independent on
// both ends), so this isn't just a second copy of gminyOverrides's shape.
let powiatOverrides = null;
let appliedPowiatOverrides = {}; // "asOf2001" | dissolvedTeryt -> whatever state its own revert needs

// The map's own attribution control shows the source for whichever variable
// is currently selected (CKE for E8, PKW for election data once added, BDL
// GUS for the rest) -- not a fixed list of every source the site ever uses.
function updateMapAttribution() {
  if (!attributionControl) return;
  if (currentSourceAttribution) attributionControl.removeAttribution(currentSourceAttribution);
  currentSourceAttribution = t("data_prefix") + VARIABLE_META[state.variable].source;
  attributionControl.addAttribution(currentSourceAttribution);
}

// The site-name credit link -- separate from updateMapAttribution() above
// (that one refreshes on every variable change; this one only needs to
// refresh on a language toggle) but uses the exact same Leaflet
// remove-then-add pattern, since L.Control.Attribution accumulates text by
// exact string match rather than replacing -- calling addAttribution again
// with new-language text would show BOTH languages at once without first
// removing whatever's currently there.
function setMapAttributionText() {
  if (!attributionControl) return;
  if (currentCreditAttribution) attributionControl.removeAttribution(currentCreditAttribution);
  currentCreditAttribution = `${t("page_title")}: <a href="https://mapa.michalgulczynski.pl">Michał Gulczyński</a>`;
  attributionControl.addAttribution(currentCreditAttribution);
}

function sliceKey(ageGroup, measure) {
  return `${ageGroup}__${measure}`;
}

function showLoading(msg) {
  const el = document.getElementById("map-status");
  el.textContent = msg;
  el.style.display = "block";
  el.classList.remove("error");
}
function hideLoading() {
  document.getElementById("map-status").style.display = "none";
}
function showError(msg) {
  const el = document.getElementById("map-status");
  el.textContent = msg;
  el.style.display = "block";
  el.classList.add("error");
}

async function loadVariable(name) {
  if (loadedData[name]) return loadedData[name];
  const meta = VARIABLE_META[name];
  const data = await fetch(meta.file).then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  });
  loadedData[name] = data;
  return data;
}

// This used to call map.setView(POLAND_BOUNDS.getCenter(), tightZoom) by
// hand instead of plain fitBounds, to trim the empty side margin fitBounds
// leaves (the sidebar makes the map viewport wider than Poland's Mercator-
// projected shape, so height is normally the binding constraint and width
// has a lot of unused space; an extra zoomSnap step of zoom used to trade
// away a few percent of the Baltic coast/Tatra tips to fill more of that
// width). Both of those hand-rolled pieces were removed 2026-07-24 because
// together they cropped the very top of Poland off-screen in some browsers:
// (a) the extra zoom step alone already ate into the margin fitBounds relies
// on, and (b) LatLngBounds.getCenter() averages raw lat/lng, which is NOT
// the vertical center of the bounds' actual Mercator-PROJECTED shape (a
// degree of latitude covers more projected pixels the further north it is,
// so the naive lat/lng average sits measurably south of the true center --
// confirmed live: ~19km/0.06 deg south for POLAND_BOUNDS). Centering the
// view there meant the window showed extra empty margin below the south
// coast while running short of the north edge, even at an otherwise-correct
// zoom. Plain fitBounds computes the center from the projection, not raw
// lat/lng, so it doesn't have this problem.
//
// {animate: false} is required, not a style choice: Leaflet's CSS-transition
// zoom animation doesn't reliably finish in some automated/headless browser
// contexts, silently leaving `_zoom` at its pre-call value forever (found
// while testing this very function -- setView appeared to do nothing at all).
function setDefaultView() {
  // invalidateSize is required, not defensive: Leaflet caches the container
  // size at construction time, and on this layout the sidebar/map are still
  // reflowing when init() runs, so the cached size can be stale (seen for
  // real: fitBounds silently collapsed to a single point). Cheap no-op if
  // the size hadn't actually changed.
  map.invalidateSize();
  const tightZoom = map.getBoundsZoom(POLAND_BOUNDS, false);
  // A fixed minZoom (6, tuned against a wide desktop viewport) turned out to
  // silently clip the map on narrow/tall mobile screens: Poland's tight fit
  // there needs a LOWER zoom (its Mercator shape is roughly square, so a
  // narrow viewport is width-bound), and the fixed floor prevented reaching
  // it, cropping ~20% off the east/west edges by default -- found by testing
  // the mobile viewport directly, not visible on desktop. Deriving minZoom
  // from the actual tight fit keeps a similar "don't zoom out too far" floor
  // on any screen shape without ever fighting the fit itself.
  map.setMinZoom(Math.min(6, tightZoom - 0.5));
  map.fitBounds(POLAND_BOUNDS, { animate: false });
}

// Builds the Leaflet layer for one level's boundary GeoJSON and swaps it
// onto the map, replacing whatever was there before. Pulled out of init()
// so switching variables across levels (e.g. powiat unemployment -> gmina
// radni) can rebuild the same layer instead of only ever creating it once.
// Shared by renderBoundaries' onEachFeature below and by
// applyGminaHistoricalOverrides, which swaps individual layers in/out of an
// already-rendered level rather than rebuilding it -- both need the exact
// same registration/hover/tooltip wiring so a swapped-in override layer
// behaves identically to a normal one.
function bindFeatureLayer(teryt, name, layer) {
  terytToLayer[teryt] = layer;
  terytToName[teryt] = name;
  layer.on({
    // Tooltip content is built lazily here, on actual hover, not for
    // every layer on every updateAll() -- at gmina scale (2479 layers)
    // eagerly rebuilding every tooltip's HTML on every year-slider tick
    // was a real, measured cost for something almost never shown.
    mouseover: (e) => {
      highlight(e.target);
      setTooltipContent(e.target, teryt, name);
    },
    // Explicit closeTooltip: with sticky tooltips some browsers/embedded
    // views don't reliably deliver the internal event Leaflet uses to
    // hide them, leaving the box stuck on screen after the cursor leaves.
    mouseout: (e) => {
      e.target.setStyle(baseStyleFor(mapValueFor(teryt), lastDomain));
      e.target.closeTooltip();
    },
    // Touch devices fire click but never mouseover, so without this a tap
    // never highlighted anything -- confirmed live on a phone-sized
    // viewport. stopPropagation is required, not defensive: this event
    // would otherwise bubble to the map's own click handler below, which
    // resets every layer to its base style and would immediately undo the
    // highlight this just applied. openTooltip is explicit for the same
    // reason setTooltipContent's search-jump caller needs it explicit --
    // mouseover auto-opens a bound tooltip, click does not. Also stands in
    // for the mouseout a touch device never fires: undoes whichever OTHER
    // layer a previous tap highlighted, since nothing else will.
    click: (e) => {
      L.DomEvent.stopPropagation(e);
      if (tapHighlightedLayer && tapHighlightedLayer !== e.target) {
        const prevTeryt = tapHighlightedLayer.feature.properties.JPT_KOD_JE;
        tapHighlightedLayer.setStyle(baseStyleFor(mapValueFor(prevTeryt), lastDomain));
        tapHighlightedLayer.closeTooltip();
      }
      tapHighlightedLayer = e.target;
      highlight(e.target);
      setTooltipContent(e.target, teryt, name);
      e.target.openTooltip();
    },
  });
  layer.bindTooltip("", { className: "region-tooltip", sticky: true });
}

function renderBoundaries(data, level) {
  if (geoLayer) map.removeLayer(geoLayer);
  // Fresh per level: a stale teryt from the previous level would either not
  // exist here (search/rankings silently show nothing for it) or, worse,
  // collide with an unrelated region that happens to share the same code.
  terytToLayer = {};
  terytToName = {};
  appliedGminaOverrides = {};
  appliedPowiatOverrides = {};
  const border = borderStyleFor(level);
  geoLayer = L.geoJSON(data, {
    style: () => ({ fillOpacity: 0.9, color: BORDER_COLOR, weight: border.weight, opacity: border.opacity }),
    onEachFeature: (feature, layer) =>
      bindFeatureLayer(feature.properties.JPT_KOD_JE, feature.properties.JPT_NAZWA_, layer),
  }).addTo(map);

  // Precomputed once per level instead of inside displayName() -- that used
  // to re-scan every single name for every single layer it was asked about,
  // an O(n^2) cost (~6 million comparisons at gmina scale) that was the
  // dominant cost of every updateAll() call.
  nameCounts = {};
  for (const n of Object.values(terytToName)) nameCounts[n] = (nameCounts[n] || 0) + 1;
}

// Builds a standalone Leaflet layer for one historical-override geometry
// and wires it up exactly like a normal boundary layer (see bindFeatureLayer)
// -- shared by both gmina- and powiat-level overrides (split/merge/
// temporaryMerge branches below), each of which needs to swap in or insert
// a layer that isn't part of the originally-loaded GeoJSON.
function buildOverrideLayer(teryt, name, geometry) {
  const border = borderStyleFor(currentLevel); // whichever level is actually being overridden right now
  const layer = L.geoJSON(
    { type: "Feature", properties: { JPT_KOD_JE: teryt, JPT_NAZWA_: name }, geometry },
    { style: () => ({ fillOpacity: 0.9, color: BORDER_COLOR, weight: border.weight, opacity: border.opacity }) }
  ).getLayers()[0];
  bindFeatureLayer(teryt, name, layer);
  return layer;
}

// See gminyOverrides above. Only meaningful at gmina level. Two kinds of
// event, both only mattering for a selected year <= validUntil (reverted
// the moment the year is back at/after it):
//  - splits: swap the parent's polygon for its pre-split (merged) shape and
//    hide the split-off child(ren)'s polygon(s).
//  - merges: insert the dissolved unit's own polygon (it isn't part of the
//    current boundary file at all -- the unit no longer exists today) and
//    shrink each absorbing unit's polygon back to its pre-merger extent.
// Cheap either way (a handful of layers touched, out of 2479 at gmina
// scale), so it's safe to call unconditionally from updateAll() on every
// year-slider tick rather than needing its own separate call sites.
async function applyGminaHistoricalOverrides(year) {
  if (currentLevel !== "gmina") return;
  if (gminyOverrides === null) {
    gminyOverrides = await fetch("data/gminy_historical_overrides.json").then((r) =>
      r.ok ? r.json() : { splits: {}, merges: {} }
    );
  }

  for (const parentTeryt in gminyOverrides.splits) {
    const { validUntil, hides, geometry } = gminyOverrides.splits[parentTeryt];
    const shouldApply = year <= validUntil;
    const isApplied = !!appliedGminaOverrides[parentTeryt];
    if (shouldApply === isApplied) continue;

    if (shouldApply) {
      const originalParentLayer = terytToLayer[parentTeryt];
      geoLayer.removeLayer(originalParentLayer);
      const mergedLayer = buildOverrideLayer(parentTeryt, terytToName[parentTeryt], geometry);
      geoLayer.addLayer(mergedLayer);

      const hiddenChildLayers = {};
      for (const childTeryt of hides) {
        hiddenChildLayers[childTeryt] = terytToLayer[childTeryt];
        geoLayer.removeLayer(terytToLayer[childTeryt]);
        delete terytToLayer[childTeryt];
        delete terytToName[childTeryt];
      }
      appliedGminaOverrides[parentTeryt] = { originalParentLayer, hiddenChildLayers };
    } else {
      const { originalParentLayer, hiddenChildLayers } = appliedGminaOverrides[parentTeryt];
      geoLayer.removeLayer(terytToLayer[parentTeryt]);
      geoLayer.addLayer(originalParentLayer);
      terytToLayer[parentTeryt] = originalParentLayer;
      terytToName[parentTeryt] = originalParentLayer.feature.properties.JPT_NAZWA_;
      for (const childTeryt in hiddenChildLayers) {
        geoLayer.addLayer(hiddenChildLayers[childTeryt]);
        terytToLayer[childTeryt] = hiddenChildLayers[childTeryt];
        terytToName[childTeryt] = hiddenChildLayers[childTeryt].feature.properties.JPT_NAZWA_;
      }
      delete appliedGminaOverrides[parentTeryt];
    }
  }

  for (const dissolvedTeryt in gminyOverrides.merges) {
    const { name, validUntil, geometry, shrinks } = gminyOverrides.merges[dissolvedTeryt];
    const shouldApply = year <= validUntil;
    const isApplied = !!appliedGminaOverrides[dissolvedTeryt];
    if (shouldApply === isApplied) continue;

    if (shouldApply) {
      const insertedLayer = buildOverrideLayer(dissolvedTeryt, name, geometry);
      geoLayer.addLayer(insertedLayer);

      const shrunkAbsorbers = {};
      for (const absorberTeryt in shrinks) {
        shrunkAbsorbers[absorberTeryt] = terytToLayer[absorberTeryt];
        geoLayer.removeLayer(terytToLayer[absorberTeryt]);
        const shrunkLayer = buildOverrideLayer(absorberTeryt, terytToName[absorberTeryt], shrinks[absorberTeryt]);
        geoLayer.addLayer(shrunkLayer);
      }
      appliedGminaOverrides[dissolvedTeryt] = { insertedLayer, shrunkAbsorbers };
    } else {
      const { insertedLayer, shrunkAbsorbers } = appliedGminaOverrides[dissolvedTeryt];
      geoLayer.removeLayer(insertedLayer);
      delete terytToLayer[dissolvedTeryt];
      delete terytToName[dissolvedTeryt];
      for (const absorberTeryt in shrunkAbsorbers) {
        geoLayer.removeLayer(terytToLayer[absorberTeryt]);
        geoLayer.addLayer(shrunkAbsorbers[absorberTeryt]);
        terytToLayer[absorberTeryt] = shrunkAbsorbers[absorberTeryt];
        terytToName[absorberTeryt] = shrunkAbsorbers[absorberTeryt].feature.properties.JPT_NAZWA_;
      }
      delete appliedGminaOverrides[dissolvedTeryt];
    }
  }

  // Recomputed since the swap can change which names collide (see
  // renderBoundaries) -- cheap at the handful-of-entries scale this runs at.
  nameCounts = {};
  for (const n of Object.values(terytToName)) nameCounts[n] = (nameCounts[n] || 0) + 1;
}

// See powiatOverrides above. Only meaningful at powiat level. Two kinds of
// event, structurally different from the gmina cases above:
//  - asOf2001: 7 powiats created 2002-01-01 (brzeziński, gołdapski, leski,
//    łobeski, sztumski, węgorzewski, wschowski) didn't exist before that --
//    a single flat {hide: [...], replace: {...}} object (not per-parent
//    pairs) since some parents (giżycki, and the three parents of łobeski)
//    each receive pieces from MORE than one hidden powiat, precomputed
//    once in etl/build_powiat_historical_overrides.py rather than modeled
//    as independent parent/child operations that would overwrite each
//    other. Monotonic cutover, same shape as gmina splits: year <= 2001.
//  - temporaryMerges: Wałbrzych lost miasto-na-prawach-powiatu status
//    2003-01-01 and regained it 2013-01-01 -- a genuine WINDOW, not a
//    before/after cutover (years before AND after the window both show it
//    independent; only [2003,2012] shows it absorbed into powiat
//    wałbrzyski). activeYears is an explicit [fromYear, toYear] pair for
//    exactly this reason.
async function applyPowiatHistoricalOverrides(year) {
  if (currentLevel !== "powiat") return;
  if (powiatOverrides === null) {
    powiatOverrides = await fetch("data/powiaty_historical_overrides.json").then((r) =>
      r.ok ? r.json() : { asOf2001: { hide: [], replace: {} }, temporaryMerges: {} }
    );
  }

  const { hide, replace } = powiatOverrides.asOf2001;
  const shouldApply2001 = year <= 2001;
  const isApplied2001 = !!appliedPowiatOverrides.asOf2001;
  if (shouldApply2001 !== isApplied2001) {
    if (shouldApply2001) {
      const hiddenLayers = {};
      for (const teryt of hide) {
        hiddenLayers[teryt] = terytToLayer[teryt];
        geoLayer.removeLayer(terytToLayer[teryt]);
        delete terytToLayer[teryt];
        delete terytToName[teryt];
      }
      const originalReplaced = {};
      for (const teryt in replace) {
        originalReplaced[teryt] = terytToLayer[teryt];
        geoLayer.removeLayer(terytToLayer[teryt]);
        const biggerLayer = buildOverrideLayer(teryt, terytToName[teryt], replace[teryt]);
        geoLayer.addLayer(biggerLayer);
        terytToLayer[teryt] = biggerLayer;
      }
      appliedPowiatOverrides.asOf2001 = { hiddenLayers, originalReplaced };
    } else {
      const { hiddenLayers, originalReplaced } = appliedPowiatOverrides.asOf2001;
      for (const teryt in originalReplaced) {
        geoLayer.removeLayer(terytToLayer[teryt]);
        geoLayer.addLayer(originalReplaced[teryt]);
        terytToLayer[teryt] = originalReplaced[teryt];
        terytToName[teryt] = originalReplaced[teryt].feature.properties.JPT_NAZWA_;
      }
      for (const teryt in hiddenLayers) {
        geoLayer.addLayer(hiddenLayers[teryt]);
        terytToLayer[teryt] = hiddenLayers[teryt];
        terytToName[teryt] = hiddenLayers[teryt].feature.properties.JPT_NAZWA_;
      }
      delete appliedPowiatOverrides.asOf2001;
    }
  }

  for (const absorbedTeryt in powiatOverrides.temporaryMerges) {
    const { name, activeYears, absorberTeryt, absorberGeometry } = powiatOverrides.temporaryMerges[absorbedTeryt];
    const shouldApply = year >= activeYears[0] && year <= activeYears[1];
    const isApplied = !!appliedPowiatOverrides[absorbedTeryt];
    if (shouldApply === isApplied) continue;

    if (shouldApply) {
      const hiddenAbsorbed = terytToLayer[absorbedTeryt];
      geoLayer.removeLayer(terytToLayer[absorbedTeryt]);
      delete terytToLayer[absorbedTeryt];
      delete terytToName[absorbedTeryt];

      const originalAbsorber = terytToLayer[absorberTeryt];
      geoLayer.removeLayer(terytToLayer[absorberTeryt]);
      const expandedLayer = buildOverrideLayer(absorberTeryt, terytToName[absorberTeryt], absorberGeometry);
      geoLayer.addLayer(expandedLayer);
      terytToLayer[absorberTeryt] = expandedLayer;

      appliedPowiatOverrides[absorbedTeryt] = { hiddenAbsorbed, originalAbsorber };
    } else {
      const { hiddenAbsorbed, originalAbsorber } = appliedPowiatOverrides[absorbedTeryt];
      geoLayer.removeLayer(terytToLayer[absorberTeryt]);
      geoLayer.addLayer(originalAbsorber);
      terytToLayer[absorberTeryt] = originalAbsorber;
      terytToName[absorberTeryt] = originalAbsorber.feature.properties.JPT_NAZWA_;

      geoLayer.addLayer(hiddenAbsorbed);
      terytToLayer[absorbedTeryt] = hiddenAbsorbed;
      terytToName[absorbedTeryt] = name;

      delete appliedPowiatOverrides[absorbedTeryt];
    }
  }

  nameCounts = {};
  for (const n of Object.values(terytToName)) nameCounts[n] = (nameCounts[n] || 0) + 1;
}

// Fetches (and caches) a level's boundary GeoJSON without touching the map
// -- used both by ensureLevel below and by init(), which needs the data
// loaded before the map object even exists.
async function loadBoundaries(level) {
  if (!loadedBoundaries[level]) {
    loadedBoundaries[level] = await fetch(BOUNDARY_FILES[level]).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    });
  }
  return loadedBoundaries[level];
}

// Loads a level's boundaries and renders them if that level isn't already
// the one on screen. Clears any in-progress search, since its results
// reference layers from whichever level was active before.
async function ensureLevel(level) {
  if (level === currentLevel) return;
  const data = await loadBoundaries(level);
  renderBoundaries(data, level);
  currentLevel = level;
  document.getElementById("search-input").value = "";
  document.getElementById("search-results").innerHTML = "";
}

// Applies `lang` to VARIABLE_META/TOPICS/VIEWS/LEVEL_LABELS/etc and the
// static HTML shell -- safe to call before ANY of the map/dropdown/panel UI
// exists (used at the very top of init()), since it only mutates data and
// the already-present static DOM. Does NOT touch anything built later
// (dropdowns, buttons, tables) -- see switchLanguage() below for the
// version that also re-renders already-built UI, used by the toggle itself.
function applyLanguageData(lang) {
  state.lang = lang;
  applyVariableMetaLanguage(lang);
  applyTopicsLanguage(lang);
  applyFixedLabelsLanguage(lang);
  document.documentElement.lang = lang;
  applyStaticStrings();
  document.getElementById("lang-pl-btn")?.classList.toggle("active", lang === "pl");
  document.getElementById("lang-en-btn")?.classList.toggle("active", lang === "en");
}

// Relabels both correlation axes' selects in place, preserving whatever
// topic/variable/level/ageGroup/measure/view is currently selected on each
// -- reuses the exact same functions the axis's own change handlers already
// call (refreshCorrVariableOptions/populateDimensionSelect/
// populateCorrViewOptions), all of which rebuild <option> innerHTML without
// touching any listener, so no risk of duplicating the 8 listeners
// buildCorrelationSelectors() wires at init(). Deliberately does NOT call
// buildCorrelationSelectors() itself -- that reseeds X/Y to fresh defaults
// every time, which would silently discard whatever comparison the user had
// actually set up just because they switched language.
function relabelCorrelationSelectors() {
  for (const prefix of ["x", "y"]) {
    const topicSelect = document.getElementById(`corr-${prefix}-topic`);
    if (!topicSelect.options.length) continue; // correlation tool not built yet (shouldn't happen post-init, stay safe)
    const keepTopic = topicSelect.value;
    topicSelect.innerHTML = topicsInUse().map((k) => `<option value="${k}">${TOPICS[k]}</option>`).join("");
    topicSelect.value = keepTopic;
    refreshCorrVariableOptions(prefix);
    const variable = document.getElementById(`corr-${prefix}-var`).value;
    const meta = VARIABLE_META[variable];
    if (meta) {
      const levelSel = document.getElementById(`corr-${prefix}-level`);
      const ageSel = document.getElementById(`corr-${prefix}-agegroup`);
      const measureSel = document.getElementById(`corr-${prefix}-measure`);
      populateDimensionSelect(levelSel, localizedLevels(meta.levels), levelSel.value);
      populateDimensionSelect(ageSel, meta.ageGroups, ageSel.value);
      populateDimensionSelect(measureSel, meta.measures, measureSel.value);
    }
    populateCorrViewOptions(prefix);
  }
}

// Relabels the "Pobierz dane" panel's variable checklist + topic headers +
// Widok checklist in place, preserving every checkbox's `checked` state
// (only the trailing label TEXT node is rewritten, the checkbox itself is
// never touched) -- deliberately NOT a call to buildDownloadPanel() itself,
// which would both re-wire the static "Zaznacz wszystko" master checkboxes'
// listeners a second time (see its own comment on why it's "wired once")
// AND reset every variable checkbox back to "only the current map variable
// checked", discarding the user's actual multi-select CSV choices.
//
// download-level/agegroup/measure are the one exception: those checklists
// are keyed by LABEL TEXT itself as their checkbox `value` (see
// updateDownloadDimensionOptions), not a stable key, so a language switch
// can't map an old checked Polish label onto its new English counterpart --
// falls back to updateDownloadDimensionOptions()'s own "nothing checked ->
// treat as all checked" default instead, the same reset a variable-checkbox
// change would trigger anyway.
function relabelDownloadPanel() {
  // Walks the EXISTING DOM by each element's own identity (data-topic on
  // <details>, the checkbox's own `value` for each variable) rather than
  // zipping against a freshly-sorted topicsInUse()/variablesInTopic() list
  // by array position -- both of those sort by the CURRENT label text
  // (PL_COLLATOR.compare against TOPICS[...]/VARIABLE_META[...].label), so
  // their order silently changes between languages (e.g. Edukacja/Ludność/
  // Polityka/... vs. Agriculture/Education/Health/...). The DOM itself was
  // only ever built once, in whatever order applied at that time, and never
  // reordered on a language switch (see the header comment on why -- order
  // stability across a toggle was a deliberate simplification) -- a
  // position-based zip against a re-sorted list silently paired the WRONG
  // topic/variable with each DOM node once the two orders diverged (real
  // bug, reported 2026-08-06: entries like "wykształcenie ludności" stayed
  // Polish, or worse, could show a variable name that isn't even in that
  // topic). Identity-based lookup can't drift this way regardless of
  // whether the two orderings agree.
  document.querySelectorAll("#download-variables > details.download-dim").forEach((details) => {
    const topic = details.dataset.topic;
    details.querySelector("summary").textContent = TOPICS[topic];
    details.querySelectorAll(".download-var-item").forEach((label) => {
      const key = label.querySelector('input[type="checkbox"]').value;
      const textNode = [...label.childNodes].find((n) => n.nodeType === Node.TEXT_NODE);
      if (textNode) textNode.textContent = " " + VARIABLE_META[key].label;
    });
  });

  const viewKeys = Object.keys(VIEWS);
  [...document.querySelectorAll("#download-view .dim-option")].forEach((label, i) => {
    const key = viewKeys[i];
    if (!key) return;
    const textNode = [...label.childNodes].find((n) => n.nodeType === Node.TEXT_NODE);
    if (textNode) textNode.textContent = " " + VIEWS[key].label;
  });

  updateDownloadDimensionOptions(); // also re-syncs the level/agegroup/measure "Zaznacz wszystko" masters
}

// Relabels the unit-overview panel's already-rendered content in place --
// the title (unit name, never translated, + its level label, which is),
// each topic <summary>, and any topic body that's currently expanded
// (reusing refreshOpenUnitOverviewTopics, the same function the year slider
// already relies on to redraw from cached data without a re-fetch).
// Deliberately does NOT call renderUnitOverviewTopics(), which would rebuild
// every <details> from scratch and collapse whatever the user had open.
function relabelUnitOverviewTopics() {
  if (!unitOverviewState) return;
  document.getElementById("unit-overview-title").textContent = `${unitOverviewState.name} (${LEVEL_LABELS[unitOverviewState.level]})`;
  for (const containerId of ["unit-overview-pane-current", "unit-overview-pane-trend-topics"]) {
    document.getElementById(containerId).querySelectorAll("details.unit-overview-topic").forEach((el) => {
      const summary = el.querySelector("summary");
      if (summary) summary.textContent = TOPICS[el.dataset.topic];
    });
  }
  refreshOpenUnitOverviewTopics("current");
  refreshOpenUnitOverviewTopics("trend");
}

// The actual toggle handler -- wired to both #lang-pl-btn/#lang-en-btn
// clicks. Mutates the underlying data (applyLanguageData), then re-renders
// every already-built piece of UI that read from it before the switch:
// dropdowns/buttons that are cheap/safe to rebuild wholesale, and the
// panels above that need a narrower relabel-in-place pass to avoid losing
// user state (checked boxes, open accordions, the correlation tool's
// current axis selections) that a full rebuild would silently discard.
function switchLanguage(lang) {
  if (lang === state.lang) return;
  applyLanguageData(lang);

  buildTopicSelect();
  buildVariableSelect();
  buildViewButtons();
  buildScaleButtons();
  buildScaleScopeButtons();
  buildDimensionSelectors();
  relabelCorrelationSelectors();
  relabelDownloadPanel();
  relabelUnitOverviewTopics();

  const widokSelect = document.getElementById("unit-overview-widok-select");
  if (widokSelect) {
    const keepWidok = widokSelect.value;
    widokSelect.innerHTML = Object.entries(VIEWS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join("");
    widokSelect.value = keepWidok;
  }

  if (resetViewBtn) resetViewBtn.title = t("reset_view_title");
  setMapAttributionText();
  updateMapAttribution();

  updateViewAvailability();
  updateMeta();
  updateAll(); // also calls updateUrl(), which re-adds ?lang= itself -- see its own comment

  localStorage.setItem("lang", lang);
}

async function init() {
  applyLanguageData(state.lang);
  document.getElementById("lang-pl-btn").addEventListener("click", () => switchLanguage("pl"));
  document.getElementById("lang-en-btn").addEventListener("click", () => switchLanguage("en"));

  if (location.protocol === "file:") {
    showError(t("err_file_protocol"));
    return;
  }
  showLoading(t("loading_boundaries"));
  try {
    await Promise.all([
      loadBoundaries(VARIABLE_META[state.variable].levels[0].key),
      loadVariable(state.variable),
    ]);
  } catch (err) {
    showError(t("err_load_failed_retry") + err.message + ")");
    return;
  }
  hideLoading();

  // No basemap tile layer -- a real map service would always show slices of
  // neighboring countries at the viewport edges. Plain background (set in
  // CSS) plus the region polygons is the only way to guarantee nothing but
  // Poland is ever visible.
  // zoomSnap/zoomDelta of 0.1 (instead of Leaflet's default whole-level
  // steps) make the +/- buttons and the initial fit change size gradually --
  // a single "+" click no longer jumps from "fits with margin" to "too big".
  map = L.map("map", {
    zoomControl: true,
    maxBounds: POLAND_BOUNDS.pad(0.08),
    minZoom: 6,
    maxZoom: 10.5,
    zoomSnap: 0.1,
    zoomDelta: 0.1,
    attributionControl: false,
    // SVG (Leaflet's default) gives every polygon its own DOM node, so
    // restyling all of them on a data change means that many individual DOM
    // writes -- measured at ~95ms for gmina's 2479 polygons, the dominant
    // cost of every year-slider tick. Canvas draws the whole layer in one
    // paint pass instead of touching per-polygon DOM nodes.
    preferCanvas: true,
  });
  setDefaultView();
  // prefix:false drops Leaflet's own "Leaflet" credit link -- not a license
  // requirement (Leaflet is BSD-2-Clause, which doesn't mandate on-screen
  // attribution), removed per explicit request.
  attributionControl = L.control.attribution({ prefix: false }).addTo(map);
  setMapAttributionText();
  updateMapAttribution();

  const ResetViewControl = L.Control.extend({
    options: { position: "topleft" },
    onAdd: () => {
      const btn = L.DomUtil.create("button", "leaflet-bar map-reset-btn");
      btn.type = "button";
      btn.title = t("reset_view_title");
      btn.textContent = "100%";
      L.DomEvent.disableClickPropagation(btn);
      btn.addEventListener("click", setDefaultView);
      resetViewBtn = btn; // so a later language toggle can retitle it -- see switchLanguage()
      return btn;
    },
  });
  map.addControl(new ResetViewControl());

  renderBoundaries(loadedBoundaries[VARIABLE_META[state.variable].levels[0].key], VARIABLE_META[state.variable].levels[0].key);
  currentLevel = VARIABLE_META[state.variable].levels[0].key;

  // Safety net for any highlight or tooltip that outlives its hover (missed
  // mouseout, or the persistent highlight left by a search jump or a tap):
  // clicking anywhere on the map itself (not on a region -- those stop
  // propagation, see bindFeatureLayer) repaints every layer and closes all
  // tooltips.
  map.on("click", () => {
    geoLayer.eachLayer((layer) => {
      layer.setStyle(baseStyleFor(mapValueFor(layer.feature.properties.JPT_KOD_JE), lastDomain));
      layer.closeTooltip();
    });
    tapHighlightedLayer = null;
  });

  buildTopicSelect();
  buildVariableSelect();
  buildViewButtons();
  buildSearch();
  buildUnitOverviewPanel();
  buildDownloadPanel();
  await restoreFromUrl();
  // Must run AFTER restoreFromUrl() -- it seeds the correlation tool's X
  // axis from state.*, which restoreFromUrl() may have just overridden
  // from URL params (variable/level/agegroup/measure/year/view).
  await buildCorrelationSelectors();
  buildScaleButtons();
  buildScaleScopeButtons();
  buildDimensionSelectors();
  updateViewAvailability();
  buildYearSlider();
  updateMapAttribution();
  updateAll();
  updateMeta();
}

// --- Dimension selectors (level / age group / measure) ---
// A single-option dimension still renders a selector, disabled, showing that
// one value -- so the UI shape is consistent whether or not a variable
// actually offers a choice for that dimension.
function populateDimensionSelect(selectEl, options, selectedKey) {
  selectEl.innerHTML = options.map((o) => `<option value="${o.key}">${o.label}</option>`).join("");
  selectEl.value = options.some((o) => o.key === selectedKey) ? selectedKey : options[0].key;
  selectEl.disabled = options.length <= 1;
  return selectEl.value;
}

function buildDimensionSelectors() {
  const meta = VARIABLE_META[state.variable];
  // Most variables' second dimension really is an age group, but a few
  // (e.g. PKD economic section) use the same {key,label} list shape for
  // something else entirely -- agegroupLabel lets those override the
  // sidebar's label instead of showing "Grupa wieku" next to a list of
  // industry sections.
  document.getElementById("agegroup-label").textContent = meta.agegroupLabel || t("label_agegroup_default");
  state.level = populateDimensionSelect(document.getElementById("level-select"), localizedLevels(meta.levels), state.level);
  state.ageGroup = populateDimensionSelect(document.getElementById("agegroup-select"), meta.ageGroups, state.ageGroup);
  state.measure = populateDimensionSelect(document.getElementById("measure-select"), meta.measures, state.measure);

  document.getElementById("level-select").onchange = (e) => { state.level = e.target.value; updateAll(); };
  // ageGroup/measure changing can change which years actually have data for
  // this specific slice (not just which years the variable has ANY data
  // for) -- resync the slider so it can never land on a year that's empty
  // for the newly chosen combination.
  document.getElementById("agegroup-select").onchange = (e) => { state.ageGroup = e.target.value; syncYearSlider(); updateViewAvailability(); updateAll(); };
  document.getElementById("measure-select").onchange = (e) => { state.measure = e.target.value; syncYearSlider(); updateViewAvailability(); updateAll(); };
}

// ageGroup/measure are optional: pass them to restrict to years where that
// EXACT slice has data, not just any slice of the variable. Needed because
// a variable's ageGroup/measure combinations aren't guaranteed to all cover
// the same years (none currently diverge, but nothing enforces that they
// can't -- e.g. a newly-added age threshold could start later than others).
function availableYears(variable, ageGroup, measure) {
  const data = loadedData[variable] || {};
  const key = ageGroup !== undefined && measure !== undefined ? sliceKey(ageGroup, measure) : null;
  const years = new Set();
  for (const teryt in data) {
    for (const year in data[teryt]) {
      if (key === null || data[teryt][year][key]) years.add(year);
    }
  }
  return [...years].sort();
}

// Years restricted to this axis's CURRENT ageGroup+measure slice, same
// reasoning as the map's own syncYearSlider -- a year with no data for
// this exact combination shouldn't be pickable at all.
function refreshCorrYears(prefix) {
  const variable = document.getElementById(`corr-${prefix}-var`).value;
  if (!variable) return;
  const ageGroup = document.getElementById(`corr-${prefix}-agegroup`).value;
  const measure = document.getElementById(`corr-${prefix}-measure`).value;
  const years = availableYears(variable, ageGroup, measure);
  const yearSelect = document.getElementById(`corr-${prefix}-year`);
  yearSelect.innerHTML = years.map((y) => `<option value="${y}">${y}</option>`).join("");
  yearSelect.value = years[years.length - 1];
}

// "Widok" mirrors the map's own view buttons (Kobiety/Mężczyźni/Ogółem/
// Różnica/Proporcja/% udziału) instead of a bare Ogółem/M/K triad -- lets
// the correlation tool compare e.g. one variable's K/M gap against another
// variable's raw rate. Gated the same way the map gates its view buttons:
// Ogółem only where this ageGroup+measure actually has a combined value,
// shares only for count-type variables. Rebuilt whenever variable/ageGroup/
// measure changes for this axis, since hasTotal can vary within one
// variable (e.g. E8 mean vs median).
function populateCorrViewOptions(prefix) {
  const variable = document.getElementById(`corr-${prefix}-var`).value;
  if (!variable) return;
  const meta = VARIABLE_META[variable];
  const ageGroup = document.getElementById(`corr-${prefix}-agegroup`).value;
  const measure = document.getElementById(`corr-${prefix}-measure`).value;
  const keys = applicableViewKeys(variable, meta, ageGroup, measure);

  const select = document.getElementById(`corr-${prefix}-view`);
  const keep = keys.includes(select.value) ? select.value : keys[0];
  select.innerHTML = keys.map((k) => `<option value="${k}">${VIEWS[k].label}</option>`).join("");
  select.value = keep;
}

// `preferred` (level/ageGroup/measure/year/view) lets the initial X-axis
// seeding below reproduce the map's CURRENT selection instead of always
// falling back to the variable's own first option -- only meaningful for
// that one call site, since preferred.* is exactly state.* AT THE TIME the
// axis is seeded to state.variable itself, so every value is guaranteed
// valid for it already. Every other caller (topic/variable/agegroup/measure
// change handlers) omits it and keeps the old "first option" behavior,
// which is still the only sensible default once the axis has been pointed
// at some OTHER variable the map isn't currently showing.
async function populateCorrDimensions(prefix, preferred = {}) {
  const variable = document.getElementById(`corr-${prefix}-var`).value;
  if (!variable) return; // this axis's current Temat has no variable at all (shouldn't happen for a real topic)
  await loadVariable(variable);
  const meta = VARIABLE_META[variable];
  populateDimensionSelect(document.getElementById(`corr-${prefix}-level`), localizedLevels(meta.levels), preferred.level ?? meta.levels[0].key);
  populateDimensionSelect(document.getElementById(`corr-${prefix}-agegroup`), meta.ageGroups, preferred.ageGroup ?? meta.ageGroups[0].key);
  populateDimensionSelect(document.getElementById(`corr-${prefix}-measure`), meta.measures, preferred.measure ?? meta.measures[0].key);
  refreshCorrYears(prefix);
  if (preferred.year !== undefined) {
    const yearSelect = document.getElementById(`corr-${prefix}-year`);
    if ([...yearSelect.options].some((o) => o.value === String(preferred.year))) yearSelect.value = String(preferred.year);
  }
  populateCorrViewOptions(prefix);
  if (preferred.view !== undefined) {
    const viewSelect = document.getElementById(`corr-${prefix}-view`);
    if ([...viewSelect.options].some((o) => o.value === preferred.view)) viewSelect.value = preferred.view;
  }
}

function levelOf(variableKey) {
  return VARIABLE_META[variableKey].levels[0].key;
}

// Both axes' Zmienna dropdowns always list every variable in the current
// Temat, at any level -- NOT filtered to match the other axis. An earlier
// version locked both axes to a shared "corrLevel" (whichever axis was
// edited most recently) and filtered the OTHER axis's list down to only
// same-level variables, which was meant to stop two variables from
// different levels being compared (a 4-digit powiat TERYT and a 4-digit
// PODREGION TERYT can collide as the SAME string for an unrelated pair of
// real places -- worse than "too little data", a genuinely wrong
// correlation) -- but it also meant that once corrLevel locked to
// "powiat" (the overwhelmingly common case on first load), gmina/
// podregion/wojewodztwo variables disappeared from BOTH dropdowns
// entirely, with no way to ever select one again (confirmed live 2026-07-27
// as a real, reported bug: "I cannot choose variables that have a
// different level than Powiat"). The level-mismatch guard now lives at
// comparison time instead (see runCorrelation's early return) -- same
// protection against a wrong/silent result, but every variable stays
// selectable on both axes at all times.
function corrVariablesFor(topic) {
  return variablesInTopic(topic);
}

// Rebuilds one axis's Zmienna list for its CURRENT Temat. Returns whether
// anything was available, so callers can skip locking onto an empty
// selection instead of crashing on it (variablesInTopic should never
// actually be empty for a real topic, but this keeps the same defensive
// shape the caller already expects).
function refreshCorrVariableOptions(prefix) {
  const topic = document.getElementById(`corr-${prefix}-topic`).value;
  const varSelect = document.getElementById(`corr-${prefix}-var`);
  const vars = corrVariablesFor(topic);
  const keep = vars.includes(varSelect.value) ? varSelect.value : vars[0];
  varSelect.innerHTML = vars.map((k) => `<option value="${k}">${VARIABLE_META[k].label}</option>`).join("");
  if (vars.length > 0) varSelect.value = keep;
  return vars.length > 0;
}

// Landing point for "this axis's variable is now settled" -- whether that
// came from picking a Zmienna directly or picking a Temat (which reseeds
// Zmienna to that topic's first option). Only refreshes THIS axis's own
// dimensions -- the other axis's variable/options are never touched by
// this anymore (see corrVariablesFor's comment for why).
async function handleCorrVariableChange(prefix) {
  const value = document.getElementById(`corr-${prefix}-var`).value;
  if (!value) return;
  await populateCorrDimensions(prefix);
}

async function buildCorrelationSelectors() {
  const allTopics = topicsInUse();
  for (const prefix of ["x", "y"]) {
    const topicSelect = document.getElementById(`corr-${prefix}-topic`);
    topicSelect.innerHTML = allTopics.map((t) => `<option value="${t}">${TOPICS[t]}</option>`).join("");
    topicSelect.addEventListener("change", () => {
      if (refreshCorrVariableOptions(prefix)) handleCorrVariableChange(prefix);
    });
    document.getElementById(`corr-${prefix}-var`).addEventListener("change", () => handleCorrVariableChange(prefix));
    document.getElementById(`corr-${prefix}-agegroup`).addEventListener("change", () => { refreshCorrYears(prefix); populateCorrViewOptions(prefix); });
    document.getElementById(`corr-${prefix}-measure`).addEventListener("change", () => { refreshCorrYears(prefix); populateCorrViewOptions(prefix); });
  }

  // Seed X with whatever the map is CURRENTLY showing (same variable,
  // level, age group/measure, year, view) -- per explicit user request,
  // rather than an arbitrary "first topic/variable" pair. Only valid to
  // call this AFTER restoreFromUrl() has settled state.* to its final
  // values (see call site in init()), otherwise X would seed from the
  // pre-URL default instead of what actually ends up on screen. Y stays
  // seeded to the LAST topic's LAST variable (its own first-option
  // defaults), so the pair starts on two different variables rather than
  // comparing one against itself.
  const xTopic = VARIABLE_META[state.variable].topic;
  document.getElementById("corr-x-topic").value = xTopic;
  refreshCorrVariableOptions("x");
  document.getElementById("corr-x-var").value = state.variable;

  const yTopic = allTopics[allTopics.length - 1];
  document.getElementById("corr-y-topic").value = yTopic;
  refreshCorrVariableOptions("y");
  const yVarSelect = document.getElementById("corr-y-var");
  const yVars = [...yVarSelect.options].map((o) => o.value);
  yVarSelect.value = yVars[yVars.length - 1];

  await Promise.all([
    populateCorrDimensions("x", { level: state.level, ageGroup: state.ageGroup, measure: state.measure, year: state.year, view: state.view }),
    populateCorrDimensions("y"),
  ]);
}

function valueFor(variable, teryt, year, ageGroup, measure) {
  const series = loadedData[variable] && loadedData[variable][teryt];
  if (!series) return null;
  const yearData = series[String(year)];
  if (!yearData) return null;
  const slice = yearData[sliceKey(ageGroup, measure)];
  if (!slice) return null;
  const view = VIEWS[state.view];
  const v = view.pick(slice);
  return Number.isFinite(v) ? v : null;
}

function mapValueFor(teryt) {
  return valueFor(state.variable, teryt, state.year, state.ageGroup, state.measure);
}

// Most variables read best scaled to ONLY the currently-shown year -- e.g.
// unemployment's map highlights that year's relative spread among powiats,
// which is the point (2003's rates were structurally different from
// 2025's). Life expectancy is the opposite case: it barely moves year to
// year, and rescaling the palette to each year's narrow slice would make
// small noise look dramatic while making the same color mean a different
// value depending which year happens to be selected -- fixedScaleAcrossYears
// (see defaultColorScaleScope) defaults THAT variable to "all" instead, but
// state.colorScaleScope is what actually decides it, and the user can
// override either way via the Zakres skali buttons.
function currentDomain() {
  const values = [];
  const data = loadedData[state.variable] || {};
  if (state.colorScaleScope === "all") {
    for (const teryt in data) {
      for (const year in data[teryt]) {
        const v = valueFor(state.variable, teryt, year, state.ageGroup, state.measure);
        if (v !== null) values.push(v);
      }
    }
    return values;
  }
  for (const teryt in data) {
    const v = mapValueFor(teryt);
    if (v !== null) values.push(v);
  }
  return values;
}

// Linear interpolation between the two nearest ranks -- the standard
// "quantile" estimator (same one R's type-7 / numpy's default use).
function quantile(sortedAsc, p) {
  if (sortedAsc.length === 1) return sortedAsc[0];
  const idx = p * (sortedAsc.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (idx - lo);
}

// Sequential, "linear" mode (default): plain equal-WIDTH bins between min
// and max. Simple and intuitive, but a few extreme outliers stretch the
// whole range and crowd everyone else into one or two buckets -- that's what
// the quantile and log modes below exist to fix.
function linearBoundariesSequential(domain, n) {
  const min = Math.min(...domain);
  const max = Math.max(...domain);
  return Array.from({ length: n + 1 }, (_, i) => min + (i / n) * (max - min));
}

// Quantile-mode boundaries, shared by both sequential and diverging quantile
// palettes below. Plain percentile interpolation (quantile()) assumes a
// roughly continuous distribution spread across many distinct values -- for
// genuinely discrete data with few of them (e.g. a binary 0/1 "Wybrani"
// measure, or a "Kandydaci" count with only half a dozen possible values),
// interpolating between ranks either lands on a fractional boundary that
// never actually occurs (0,5 between a binary 0/1) or, when many data
// points repeat the same value, produces several IDENTICAL boundaries --
// several buckets covering nothing, which is what showed up as "several
// identical quantiles" for real. Below `n` distinct values, use one bucket
// per distinct value instead (split at the midpoints between them, so
// nothing repeats and nothing falls on a value that can't occur).
//
// Above `n` distinct values, plain percentile interpolation is used, but
// its own result is STILL deduplicated afterward -- a distribution that's
// heavily skewed toward a few small values (typical for a count, e.g. most
// gminy having 0-3 candidates and a handful having many more) can have
// SEVERAL of the n+1 percentile cuts land on that exact same crowded value
// even though the domain has plenty of other distinct values elsewhere.
//
// Either way, returns FEWER than n+1 boundaries whenever this collapsing
// happens; callers must size their own bucket count/color ramp off the
// returned array's actual length, not assume it's always n+1 (see
// quantileSequentialPalette/quantileDivergingPalette).
function quantileBoundaries(domain, n) {
  // An EMPTY domain (e.g. a no-sex-data variable's Kobiety view, gated off
  // in the real UI but still reachable by legend-building code directly)
  // has 0 unique values, which satisfies "unique.length <= n" same as any
  // other sparse domain below -- but unique[0]/unique[last] on an empty
  // array are both undefined, which crashed legendValueFormat downstream.
  // Nothing will ever actually be colored against these boundaries anyway
  // (colorFor short-circuits on value === null before reaching them), so
  // any valid constant boundary set is fine here -- just needs to not be
  // undefined.
  if (domain.length === 0) return Array.from({ length: n + 1 }, () => 0);
  const sorted = [...domain].sort((a, b) => a - b);
  const unique = [...new Set(sorted)];
  if (unique.length <= n) {
    return [unique[0], ...unique.slice(1).map((v, i) => (unique[i] + v) / 2), unique[unique.length - 1]];
  }
  const raw = Array.from({ length: n + 1 }, (_, i) => quantile(sorted, i / n));
  return raw.filter((v, i) => i === 0 || v !== raw[i - 1]);
}

// Sequential, "log" mode: equal-WIDTH buckets in log space, i.e. equal
// RATIO per bucket rather than equal count. Values <= 0 have no logarithm --
// clamped to a tiny positive MAGNITUDE so they still land in the lowest
// bucket instead of breaking the scale.
//
// This is called both for genuinely sequential-kind views (Kobiety/
// Mężczyźni/Ogółem, always >= 0 in practice) and for a diverging view whose
// domain happens to sit entirely on one side of center (paletteFor routes
// that case here too, treating it like a plain sequential scale -- see the
// one-sided-domain comment above paletteFor). That second case can hand
// this an ENTIRELY NEGATIVE domain (e.g. kluby_sportowe's Różnica K-M is
// negative in every powiat -- men outnumber women in sports clubs
// everywhere). Confirmed live this used to break: clamping every value to
// the SAME positive epsilon via Math.max(v, 1e-6) collapsed lnMin/lnMax to
// one point when there was no positive value anywhere to anchor the range,
// making every boundary identical -- the whole map then rendered as one
// flat color, all buckets width-zero. Working in MAGNITUDE (abs value)
// instead of raw value fixes this for any one-sided domain regardless of
// which side it's on, then re-applies the domain's own sign to the result
// -- a no-op for the ordinary non-negative case (magnitude === value there).
function logBoundariesSequential(domain, n) {
  const magnitude = (v) => Math.max(Math.abs(v), 1e-6);
  const allNonPositive = domain.length > 0 && domain.every((v) => v <= 0);
  const magnitudes = domain.map(magnitude);
  const lnMin = Math.log(Math.min(...magnitudes));
  const lnMax = Math.log(Math.max(...magnitudes));
  return Array.from({ length: n + 1 }, (_, i) => {
    // Ascending magnitude is ascending VALUE for a non-negative domain, but
    // DESCENDING value for an all-negative one (more negative = further
    // from zero = larger magnitude) -- walk the exponent backwards in that
    // case so boundaries still come out in the ascending order bucketIndex
    // assumes.
    const t = i / n;
    const exponent = allNonPositive ? lnMax - t * (lnMax - lnMin) : lnMin + t * (lnMax - lnMin);
    const mag = Math.exp(exponent);
    return allNonPositive ? -mag : mag;
  });
}

// Shared by linear and log/symlog diverging modes (NOT quantile below,
// which has a real, stated reason to scale each arm independently -- an
// outlier on one side shouldn't wash out the other side's spread). Linear
// and log both inherited that same per-arm-only scaling from an earlier
// shared helper with no equivalent justification of their own -- confirmed
// live this was actually wrong: Wynagrodzenia's K-M gap reaches -7056 zł
// on the "men ahead" side but only +1050 zł on "women ahead" (linear), and
// its K/M ratio's innermost boundaries sat at 0.9993/1.0007 -- the closest-
// to-1 real data points on each side -- instead of true equality at 1.0
// (log). Scaling each arm to its own extreme/closest-point gave wildly
// different bucket widths and an off-center "equality" boundary, which
// reads as a construction bug rather than real skew once checked against
// the actual numbers.
//
// `belowDists`/`aboveDists` are already-transformed distances from center
// (raw for linear, log-magnitude for ratio-style log, symlog-magnitude for
// difference-style log -- see the two callers), always >= 0.
// `combine(distance, sign)` turns a spaced distance back into an actual
// boundary value (sign is -1 for the below-center arm, +1 for above).
//
// Both arms share ONE radius -- the larger side's real extreme -- so the
// scale is symmetric around center, with n buckets evenly spaced across
// the full 2*radius span. This also gives the true center bucket a real,
// non-zero width instead of collapsing to whatever the single closest-to-
// center data point happened to be (which is what produced the "0 to 0"
// middle bin E8 matematyka's linear legend showed, and the 0.9993/1.0007
// near-miss on the log ratio scale).
// belowDists/aboveDists are assumed genuinely two-sided here -- paletteFor()
// below routes a one-sided domain (e.g. life expectancy's K-M, never
// negative) to the sequential palette/boundaries instead of calling this at
// all, so a real center-to-white-to-extreme diverging spread is never asked
// to represent data that only exists on one side of center. The
// belowDists.length===0 fallback below only fires for a domain with NO real
// data at all (nothing rendered yet / a slice with zero non-null values).
function symmetricDivergingBoundaries(belowDists, aboveDists, n, combine) {
  if (belowDists.length === 0 && aboveDists.length === 0) {
    const c = combine(0, 1);
    return Array.from({ length: n + 1 }, () => c);
  }
  const radius = Math.max(...belowDists, ...aboveDists);
  return Array.from({ length: n + 1 }, (_, i) => {
    const signedDist = (i - n / 2) * ((2 * radius) / n);
    return signedDist < 0 ? combine(-signedDist, -1) : combine(signedDist, 1);
  });
}

// Shared by linear and log diverging boundaries for a RATIO-style view
// (view.logScale === true, e.g. K/M or M/K, center > 0): a ratio's true
// mirror-image is its RECIPROCAL (1/x), not an additive reflection
// (2*center - x) -- so "which side is wider" has to be judged in log space
// too, the same way logBoundariesDiverging's ratio branch already does it.
// Returns the two OUTER edges in RAW units: the wider side keeps its own
// real extreme, the narrower side's edge is that same extreme MIRRORED
// (reciprocal) onto the other side of center -- giving linear and log scale
// modes the exact same overall range, see linearBoundariesDiverging/
// logBoundariesDiverging below for how each then divides the INSIDE of
// that shared range differently. A fully-empty domain collapses both
// edges to `center` (radius 0), matching symmetricDivergingBoundaries's
// own empty-domain fallback.
//
// A ratio can be exactly 0 for real (not just theoretically) -- e.g.
// Proporcja K/M for a unit with zero women candidates -- and unlike the
// sequential/one-sided log path (logBoundariesSequential's own
// magnitude()), this had NO clamp before taking Math.log(), so a single
// real 0 anywhere in the domain made belowLogDist come out Infinity (log
// center - log(0) = log center - (-Infinity)), which cascaded through
// radiusLog into aboveEdge = Infinity and every downstream boundary
// becoming NaN or Infinity -- confirmed live: "Wybory wójtów" ->
// Kandydaci -> Proporcja K/M under Logarytmiczna painted literally every
// gmina the same single color (bucketIndex's `value < NaN` comparison is
// always false, so every value fell through to the same last bucket), and
// under Liniowa the upper half of the scale was equally broken. Clamped
// the same way magnitude() already does for the sequential case.
function ratioDivergingEdges(domain, center) {
  const safeLog = (v) => Math.log(Math.max(v, 1e-6));
  const logCenter = safeLog(center);
  const belowVals = domain.filter((v) => v < center);
  const aboveVals = domain.filter((v) => v >= center);
  const belowLogDist = belowVals.length ? Math.max(...belowVals.map((v) => logCenter - safeLog(v))) : 0;
  const aboveLogDist = aboveVals.length ? Math.max(...aboveVals.map((v) => safeLog(v) - logCenter)) : 0;
  const radiusLog = Math.max(belowLogDist, aboveLogDist);
  return { belowEdge: Math.exp(logCenter - radiusLog), aboveEdge: Math.exp(logCenter + radiusLog) };
}

// Diverging, "linear" mode (default).
function linearBoundariesDiverging(domain, view, n) {
  const center = view.center ?? 0;
  if (view.logScale) {
    // Each arm is divided evenly in RAW units from center out to its own
    // edge (which may be the real extreme, or the OTHER side's real
    // extreme mirrored onto this one, see ratioDivergingEdges) -- NOT one
    // continuous ramp across the whole [belowEdge, aboveEdge] span, since
    // that span usually isn't raw-symmetric around center (only log-
    // symmetric) and a single ramp would let "center" drift off the
    // true middle boundary pair, so equal (ratio = 1) would stop landing
    // in the white bucket. Each arm's own step size differs (a wider arm's
    // steps are bigger in raw terms), which is exactly what "divide it
    // linearly" should mean once the shared range comes from log space.
    const { belowEdge, aboveEdge } = ratioDivergingEdges(domain, center);
    const half = n / 2;
    const belowStep = (center - belowEdge) / half;
    const aboveStep = (aboveEdge - center) / half;
    return Array.from({ length: n + 1 }, (_, i) =>
      i <= half ? center - (half - i) * belowStep : center + (i - half) * aboveStep
    );
  }
  const below = domain.filter((v) => v < center).map((v) => center - v);
  const above = domain.filter((v) => v >= center).map((v) => v - center);
  return symmetricDivergingBoundaries(below, above, n, (d, sign) => center + sign * d);
}

// N shades of `hexColor` from pale (near white) to full saturation, evenly
// spaced -- same color-mix-toward-white idiom as DIVERGING_STEPS/
// SEQUENTIAL_STEPS_RED above, generalized to an arbitrary count instead of
// a fixed array, since quantileDivergingPalette below doesn't know ahead of
// time how many buckets will land on a given side. n===1 returns just the
// pure hue (nothing to grade against).
function shadesTowardWhite(hexColor, n) {
  if (n <= 1) return [hexColor];
  return Array.from({ length: n }, (_, i) => {
    const pct = Math.round(25 + (i * (100 - 25)) / (n - 1));
    return pct >= 100 ? hexColor : `color-mix(in oklch, ${hexColor} ${pct}%, #ffffff)`;
  });
}

// Diverging, "quantile" mode: unlike linear/log (unchanged, still per-arm
// symmetric around center, see symmetricDivergingBoundaries above), this
// divides the WHOLE domain into QUANTILE_BUCKETS straight quantiles --
// ignoring sign for the split itself. Colors then follow an "appropriate
// scale" (2026-07-27 correction to an earlier flat-3-color attempt): any
// bucket that actually SPANS center is white regardless of position, but
// buckets on the same side are graded by distance from center -- palest
// closest to center, full saturation at the most extreme -- using the same
// red/blue hue convention as every other view (more women = red, more men =
// blue, flipped for reverseDiverging). The number of buckets on each side
// isn't fixed (a skewed domain can put most of them on one side and just one
// on the other), so the grading is generated for however many actually land
// there, not sampled from a fixed-length array.
function quantileDivergingPalette(domain, view) {
  const center = view.center ?? 0;
  if (domain.length === 0) {
    return {
      steps: Array.from({ length: QUANTILE_BUCKETS }, () => "#ffffff"),
      boundaries: Array.from({ length: QUANTILE_BUCKETS + 1 }, () => center),
    };
  }
  // See quantileBoundaries's own comment -- returns FEWER than
  // QUANTILE_BUCKETS+1 boundaries for a domain with few distinct values
  // (e.g. Różnica's -1/0/1 for a binary elected-mayor measure), so `n` here
  // is the ACTUAL bucket count, not necessarily QUANTILE_BUCKETS -- every
  // loop below already keys off `n`, so this is the only line that needed
  // to change to make the rest of the function correctly handle fewer
  // buckets.
  const boundaries = quantileBoundaries(domain, QUANTILE_BUCKETS);
  const n = boundaries.length - 1;
  const aboveIsRed = !view.reverseDiverging;

  const classOf = (i) => {
    if (boundaries[i] >= center) return "above";
    if (boundaries[i + 1] <= center) return "below";
    return "white";
  };
  // Ascending bucket index is ascending VALUE -- for the "above" arm that's
  // also ascending distance from center (closest-to-center first), but for
  // the "below" arm it's DESCENDING distance (most extreme/negative first),
  // so that side's index list is reversed before grading closest-first.
  const aboveIdxs = [];
  const belowIdxs = [];
  for (let i = 0; i < n; i++) {
    const c = classOf(i);
    if (c === "above") aboveIdxs.push(i);
    else if (c === "below") belowIdxs.push(i);
  }
  belowIdxs.reverse();

  const aboveShades = shadesTowardWhite(aboveIsRed ? RED_HUE : BLUE_HUE, aboveIdxs.length);
  const belowShades = shadesTowardWhite(aboveIsRed ? BLUE_HUE : RED_HUE, belowIdxs.length);

  const steps = Array.from({ length: n }, () => "#ffffff");
  aboveIdxs.forEach((idx, rank) => (steps[idx] = aboveShades[rank]));
  belowIdxs.forEach((idx, rank) => (steps[idx] = belowShades[rank]));
  return { steps, boundaries };
}

// Diverging, "log" mode: ratio-style views (center > 0, e.g. K/M) keep the
// original multiplicative symmetry -- 2x and 0.5x land equally far from
// center, which only holds in log space. Difference-style views (center =
// 0) use a "symlog" transform (sign-preserving log1p of the distance from
// center) instead of a plain log, since a plain log is undefined at/below
// zero and a raw difference can be zero or negative.
function logBoundariesDiverging(domain, view, n) {
  const center = view.center ?? 0;
  if (view.logScale) {
    // Same shared [belowEdge, aboveEdge] range linearBoundariesDiverging's
    // ratio branch uses (see ratioDivergingEdges) -- log mode just divides
    // the INSIDE of that range evenly in log space instead of raw space,
    // which is what naturally keeps center exactly between the middle
    // boundary pair here (log(belowEdge) and log(aboveEdge) are additively
    // symmetric around log(center) by construction, unlike the raw values).
    const { belowEdge, aboveEdge } = ratioDivergingEdges(domain, center);
    const logBelowEdge = Math.log(belowEdge);
    const logAboveEdge = Math.log(aboveEdge);
    return Array.from({ length: n + 1 }, (_, i) => Math.exp(logBelowEdge + (i / n) * (logAboveEdge - logBelowEdge)));
  }
  const symlog = (v) => Math.sign(v - center) * Math.log1p(Math.abs(v - center));
  const invSymlog = (t) => center + Math.sign(t) * Math.expm1(Math.abs(t));
  const below = domain.filter((v) => v < center).map((v) => Math.abs(symlog(v)));
  const above = domain.filter((v) => v >= center).map((v) => Math.abs(symlog(v)));
  return symmetricDivergingBoundaries(below, above, n, (d, sign) => invSymlog(sign * d));
}

// The N+1 boundary values (original data units) between the N color
// buckets -- shared by colorFor (to assign a color) and updateLegend (to
// label exactly where each color starts/ends), so the two can never drift
// apart the way they briefly did for the ratio view.
// NOTE: "quantile" never reaches here -- paletteFor() below always
// intercepts that scale earlier, for both sequential and diverging views
// (it needs to pick colors and boundaries together at a fixed
// QUANTILE_BUCKETS count, not colors sampled from a fixed-length palette
// array), so this function only ever sees linear/log mode.
function colorBoundaries(domain, view, steps) {
  const n = steps.length;
  if (view.kind === "sequential") {
    if (state.colorScale === "log") return logBoundariesSequential(domain, n);
    return linearBoundariesSequential(domain, n);
  }
  if (state.colorScale === "log") return logBoundariesDiverging(domain, view, n);
  return linearBoundariesDiverging(domain, view, n);
}

function bucketIndex(value, boundaries) {
  const n = boundaries.length - 1;
  for (let i = 0; i < n; i++) {
    if (value < boundaries[i + 1]) return i;
  }
  return n - 1;
}

// Single source of truth for "which color ramp, in which order, does this
// view use" -- colorFor (map fill) and updateLegend (swatches + labels)
// both call this, so the two can never drift apart the way they briefly
// did for the ratio view in an earlier pass.
function stepsForView(view) {
  if (view.kind === "sequential") {
    if (view.sexColor === "k") return SEQUENTIAL_STEPS_RED;
    if (view.sexColor === "m") return SEQUENTIAL_STEPS_BLUE;
    return SEQUENTIAL_STEPS_NEUTRAL;
  }
  return view.reverseDiverging ? [...DIVERGING_STEPS].reverse() : DIVERGING_STEPS;
}

// Which single hue a sequential-shaped view grades toward white -- used only
// for the quantile scale (see QUANTILE_BUCKETS), which generates its palette
// on the fly via shadesTowardWhite rather than sampling a fixed-length
// SEQUENTIAL_STEPS_* array, since it always needs exactly QUANTILE_BUCKETS
// entries regardless of how many the linear/log arrays happen to have.
function hueForView(view) {
  if (view.sexColor === "k") return RED_HUE;
  if (view.sexColor === "m") return BLUE_HUE;
  return NEUTRAL_HUE;
}

// Single source of truth for "which colors AND which boundaries does this
// view/domain combination use" -- the two must be decided TOGETHER, not
// separately (stepsForView then colorBoundaries): a one-sided diverging
// domain needs a different PALETTE, not just different boundary math, so
// whichever steps get used have to be the exact ones the boundaries were
// computed for. colorFor, updateLegend, and the PNG/SVG export legend all
// call this instead of the two separately, so they can never drift apart.
//
// A one-sided domain (e.g. life expectancy's K-M, never negative -- women
// never live shorter than men in any powiat/podregion) used to still get
// the full two-hue DIVERGING_STEPS palette assigned by raw bucket index:
// boundaries correctly swept center..max on the populated side, but bucket
// 0 was always DIVERGING_STEPS[0] (blue) and the middle bucket was always
// white regardless of where the real data actually sat -- confirmed live,
// life_expectancy's Różnica (5.7-10.2 year gap, every powiat) painted its
// SMALLEST real gap white (falsely reading as "near equality") and never
// used blue at all (no real value was ever low enough to reach it), wasting
// half the palette's resolution on an empty range. Switched to a plain
// sequential scale over the raw one-sided values (min real value = palest,
// max = fullest -- same treatment as the Kobiety/Mężczyźni magnitude views,
// reusing their exact palettes so hue-to-sex meaning stays consistent
// everywhere) whenever a domain doesn't actually straddle center.
// Shared by both quantile branches below that treat their domain as plain
// sequential values (the real sequential-kind case, and the one-sided
// diverging-as-sequential case) -- the two differed only in which hue they
// looked up, everything else (precomputed steps + quantile boundaries at
// the fixed QUANTILE_BUCKETS count) was identical.
function quantileSequentialPalette(domain, hue) {
  const boundaries = quantileBoundaries(domain, QUANTILE_BUCKETS);
  const n = boundaries.length - 1;
  // The precomputed QUANTILE_STEPS_BY_HUE cache is always QUANTILE_BUCKETS
  // long -- fine for the common case, but reusing just its first n entries
  // for a domain with fewer distinct values would hand out only the
  // PALEST shades (a binary 0/1 domain would get shade 1-of-7 and
  // 2-of-7, barely distinguishable) instead of a ramp that actually
  // spans pale-to-full across however many buckets there really are.
  const steps = n === QUANTILE_BUCKETS ? QUANTILE_STEPS_BY_HUE[hue] : shadesTowardWhite(hue, n);
  return { steps, boundaries };
}

// Below this many distinct values, "equal-width" (Liniowa), "equal-ratio"
// (Logarytmiczna) and "equal-count" (Kwantyle) stop being meaningfully
// different choices -- with only a couple of real data points (a binary
// 0/1 "Wybrani" measure, say), all three would just be describing the same
// handful of points under a different label, and forcing a FIXED 8-bucket
// split (whatever the scale's own steps array length happens to be) fills
// the legend with equal-width ranges that never actually occur -- the same
// class of bug quantileBoundaries fixed for Kwantyle specifically, but
// Liniowa/Logarytmiczna go through entirely separate boundary functions
// that know nothing about it (confirmed live: switching a binary domain to
// Liniowa still showed six empty intermediate ranges even after that fix).
// Below the threshold, paletteFor routes to the quantile-style one-bucket-
// per-value palette regardless of which scale is actually selected.
function sparseDomain(domain) {
  return new Set(domain).size <= QUANTILE_BUCKETS;
}

// The view's own "nothing happened here" value always renders white for a
// sequential-shaped palette (both the pure-sequential kind, and the
// one-sided-diverging-as-sequential case below), matching the convention
// the diverging scales already use for their own center. For plain
// magnitude views (Kobiety/Mężczyźni/Ogółem/% udziału) that baseline is
// literally 0 -- but for a one-sided RATIO view (Proporcja K/M, center=1,
// e.g. every unit happens to have more men than women this year) it's 1,
// true equality, not the number 0, same reasoning the two-sided diverging
// branch already applies unconditionally to its own center. Both callers
// below pass `view.center ?? 0`, so this one function covers both.
//
// For Logarytmiczna specifically, excluding the baseline from the ramp
// also removes the need to smuggle a literal 0 into a log-scaled range at
// all: log(0) is undefined, which is why that path clamped 0 to a tiny
// epsilon magnitude in the first place, wasting most of the ramp on the
// empty gap between that epsilon and the first real value (see
// trimEmptyEdges) -- excluding it up front means whatever's left really is
// strictly on one side, no clamping hack needed.
//
// `computeFor` is whichever of the existing scale-specific palette
// functions would have run on the full domain -- called instead on
// whatever's left after excluding the baseline, which -- given this is
// only ever called from a branch already confirmed one-sided -- must be
// entirely on ONE side of it (never straddling), so the white bucket goes
// at whichever end the baseline actually sits at: the low end for a plain
// magnitude view (0 is always the domain's minimum, never its maximum,
// short of every value being exactly 0), but possibly the HIGH end for a
// one-sided ratio view (e.g. every unit ≤ 1 -- 1 would be the domain's
// maximum, not minimum, in that case). Kept domain-agnostic (doesn't care
// which scale/hue) so it wraps all three scales identically, per "as in
// the standard scales" -- Liniowa, Logarytmiczna and Kwantyle all get the
// same treatment.
function paletteWithBaselineWhite(domain, baseline, computeFor) {
  if (!domain.some((v) => v === baseline)) return computeFor(domain);
  const rest = domain.filter((v) => v !== baseline);
  if (rest.length === 0) return { steps: ["#ffffff"], boundaries: [baseline, baseline] };
  const sub = computeFor(rest);
  if (baseline <= Math.min(...rest)) return { steps: ["#ffffff", ...sub.steps], boundaries: [baseline, ...sub.boundaries] };
  return { steps: [...sub.steps, "#ffffff"], boundaries: [...sub.boundaries, baseline] };
}

function paletteFor(domain, view) {
  if (view.kind === "sequential") {
    return paletteWithBaselineWhite(domain, view.center ?? 0, (d) => {
      if (state.colorScale === "quantile" || sparseDomain(d)) return quantileSequentialPalette(d, hueForView(view));
      const steps = stepsForView(view);
      return { steps, boundaries: colorBoundaries(d, view, steps) };
    });
  }
  const center = view.center ?? 0;
  const hasBelow = domain.some((v) => v < center);
  const hasAbove = domain.some((v) => v >= center);
  if (hasBelow === hasAbove) {
    // Either genuinely two-sided (both true), or no real data at all
    // (both false) -- the latter already collapses to one repeated
    // center/white value, no special-casing needed either way.
    if (state.colorScale === "quantile" || sparseDomain(domain)) return quantileDivergingPalette(domain, view);
    const steps = stepsForView(view);
    return { steps, boundaries: colorBoundaries(domain, view, steps) };
  }
  // reverseDiverging flips which raw side means "more women" (red) vs "more
  // men" (blue) -- same convention stepsForView already applies to the
  // two-sided palette (see ratioInverse's comment near VIEWS above).
  const redSide = view.reverseDiverging ? hasBelow : hasAbove;
  return paletteWithBaselineWhite(domain, center, (d) => {
    if (state.colorScale === "quantile" || sparseDomain(d)) return quantileSequentialPalette(d, redSide ? RED_HUE : BLUE_HUE);
    const steps = redSide ? SEQUENTIAL_STEPS_RED : SEQUENTIAL_STEPS_BLUE;
    const n = steps.length;
    const boundaries = state.colorScale === "log" ? logBoundariesSequential(d, n) : linearBoundariesSequential(d, n);
    return { steps, boundaries };
  });
}

function colorFor(value, domain) {
  const view = VIEWS[state.view];
  if (value === null) return MISSING_COLOR;
  const { steps, boundaries } = paletteFor(domain, view);
  return steps[bucketIndex(value, boundaries)];
}

function highlight(layer) {
  layer.setStyle({ weight: 2, color: "#0b0b0b" });
  layer.bringToFront();
}

// The actual data-driven fill for a powiat -- used both when painting the
// map and when restoring a layer after hover. NEVER use geoJSON's own
// resetStyle() for that restoration: called with no argument it resets
// EVERY layer in the group to the bare style() callback passed to
// L.geoJSON, which never set fillColor -- Leaflet then falls back to the
// border color (white) for the fill, turning the whole map blank. This bit
// us for real: any mouseout was capable of whiting out the entire map, not
// just the hovered polygon.
function baseStyleFor(value, domain) {
  const border = borderStyleFor(state.level);
  return { fillColor: colorFor(value, domain), fillOpacity: 0.9, color: BORDER_COLOR, weight: border.weight, opacity: border.opacity };
}

// A small negative value that rounds to zero at whatever precision just got
// applied (e.g. -0.03 at 1 decimal) still carries its original sign into
// toLocaleString, showing a bare "-0" -- there's no such thing as a negative
// zero to display, so strip the sign in that one case. Shared by every
// Polish-locale number formatter below (formatPl, legendValueFormat) so the
// same regex doesn't drift between copies.
function stripNegativeZero(formatted) {
  return /^-0([,.]0*)?$/.test(formatted) ? formatted.slice(1) : formatted;
}

// Polish locale throughout the UI: comma decimal separator, space thousands
// (e.g. "1,5" not "1.5"; "10 000" not "10,000") -- EXCEPT at four digits and
// above, where both the separator and decimals are dropped ("10000" not
// "10 000,0"): a space-grouped decimal reads as cluttered at that magnitude
// (wages, headcounts) and the extra precision isn't meaningful there. Never
// used for the CSV export, which formats numbers itself (see csvField) --
// full precision, Polish "," decimal to match the ";"-delimited file.
//
// padDecimals: without it, toLocaleString only sets maximumFractionDigits,
// so a value that happens to round evenly (e.g. Różnica = 4,0) prints as
// plain "4" while a neighboring value from the SAME variable/widok prints
// as "4,9" -- an inconsistent decimal count across values that all share
// one fixed, meaningful precision (view.decimals). Pass true wherever the
// number being formatted has such a defined precision (matches
// legendValueFormat below, which has always done this for the legend) --
// left false by default for callers like axis tick labels, where the
// "right" number of decimals varies per tick and forcing one would print
// misleading trailing zeros on otherwise-round numbers (e.g. a log-scale
// tick at exactly 100 showing "100,00").
// Locale follows state.lang (pl-PL / en-US) despite the name -- kept as
// "formatPl" rather than renamed, since it's called from ~30 sites across
// this file and a rename buys nothing functional. The ">= 1000 -> drop
// grouping/decimals" rule above is a Polish-specific readability call (see
// the comment above this function) that doesn't apply to English, where
// comma-grouped four-digit-plus numbers (e.g. "12,345") are the completely
// normal, unambiguous way to read them -- so that branch only fires for
// "pl", English always takes the grouped/precision-respecting branch.
function formatPl(n, maxFractionDigits, padDecimals) {
  const locale = state.lang === "en" ? "en-US" : "pl-PL";
  const decimals = maxFractionDigits ?? 2;
  const formatted =
    state.lang !== "en" && Math.abs(n) >= 1000
      ? n.toLocaleString(locale, { maximumFractionDigits: 0, useGrouping: false })
      : n.toLocaleString(locale, { minimumFractionDigits: padDecimals ? decimals : 0, maximumFractionDigits: decimals, useGrouping: true });
  return stripNegativeZero(formatted);
}

// Pulled out of formatValue() so the unit-overview panel can format a cell
// for an arbitrary (view, unit) pair -- one table there mixes several
// variables and several widoki at once, none of it tied to the map's own
// state.view/state.variable/state.measure the way every other caller is.
// "na 100 tys." (pl) / "per 100,000" (en) -- the unit STRING itself changes
// per language (see variables.en.js), so a plain `unit === "na 100 tys."`
// comparison would silently stop matching once VARIABLE_META's own unit
// fields are mutated to English. Checking membership in both languages'
// spellings here keeps this correct regardless of which one is currently
// live, same pattern as AXIS_LABEL_GENERIC above.
const PER100K_UNITS = new Set(["na 100 tys.", "per 100,000"]);
function formatValueWithView(v, view, unit, isIntegerData) {
  if (v === null || v === undefined) return t("no_data");
  // 0/0 -- both sexes genuinely zero (e.g. a variable with zero students of
  // either sex some year), as distinct from Infinity below. Only shareWomen/
  // shareMen's k+(k+m) can land here: their shared denominator k+m is zero
  // ONLY when both k and m are (a lone-sided zero can't make k+m zero when
  // counts are never negative), so there's no single empty side to name --
  // "brak danych"/"no data" is the honest label, not "no men"/"no women".
  if (Number.isNaN(v)) return t("no_data");
  // Infinity -- a nonzero count divided by a genuine zero on the OTHER side
  // (e.g. Proporcja M/K for an all-women council: zero men). Unlike the 0/0
  // case above, this DOES identify a single empty side, so name it directly
  // instead of the generic "no data" -- only ratio/ratioInverse can land
  // here (shareWomen/shareMen's denominator is the 0/0 case instead).
  if (!Number.isFinite(v)) {
    if (view === VIEWS.ratio) return t("no_men"); // k/m, m was the zero denominator
    if (view === VIEWS.ratioInverse) return t("no_women"); // m/k, k was the zero denominator
    return t("no_data"); // shouldn't be reachable from any other view, but stay safe
  }
  // Subtracting two percentages is a point difference, not itself a
  // percentage (e.g. 65% minus 60% is "5 p.p.", not "5%") -- only applies to
  // Różnica, since ratio/share views already override their own unit above.
  if (view === VIEWS.diff && unit === "%") unit = t("percentage_point_unit");
  // Same idea for a "per 100 000" rate: the difference of two such rates
  // isn't itself "per 100 000" of anything -- there's no clean unit for it
  // (unlike % -> p.p.), so it's shown bare rather than with a misleading
  // "na 100 tys." suffix.
  if (view === VIEWS.diff && PER100K_UNITS.has(unit)) unit = "";
  const formatted = formatPl(v, effectiveDecimals(view, isIntegerData), true);
  return unit ? formatted + " " + unit : formatted;
}

function formatValue(v) {
  const view = VIEWS[state.view];
  const unit = view.unit !== undefined ? view.unit : unitFor(VARIABLE_META[state.variable], state.measure);
  const isIntegerData = isIntegerValuedSlice(state.variable, state.ageGroup, state.measure);
  return formatValueWithView(v, view, unit, isIntegerData);
}

async function updateAll() {
  if (!geoLayer) return;
  await applyGminaHistoricalOverrides(state.year);
  await applyPowiatHistoricalOverrides(state.year);
  const domain = currentDomain();
  lastDomain = domain;
  // Tooltip content is NOT rebuilt here -- see setTooltipContent, built
  // lazily on hover instead. At gmina scale this loop is already the most
  // expensive per-frame cost (2479 style recalcs); doing 2479 unnecessary
  // string-builds and DOM writes for tooltips nobody is currently looking
  // at made it measurably worse.
  geoLayer.eachLayer((layer) => {
    const teryt = layer.feature.properties.JPT_KOD_JE;
    const value = mapValueFor(teryt);
    layer.setStyle(baseStyleFor(value, domain));
  });
  updateLegend(domain);
  updateRankings(domain);
  updateUrl();
  refreshOpenUnitOverviewTopics("current"); // keeps "Stan obecny" in sync with the map's own year slider
}

// Deliberately does NOT reuse formatPl() -- that function drops decimals
// (and thousands grouping) entirely once |n| >= 1000, which is fine for a
// single readout (tooltip/sidebar current value) but breaks a LEGEND, where
// every bucket boundary needs the SAME number of decimal digits to read as
// one consistent scale. Fixing minimumFractionDigits === maximumFractionDigits
// === the view's own decimals guarantees that -- e.g. "999,5 – 1 500,0", not
// "999,5 – 1500" (formatPl would drop both the decimal and the grouping on
// the second number just because it crossed 1000).
function legendValueFormat(v) {
  const view = VIEWS[state.view];
  const isIntegerData = isIntegerValuedSlice(state.variable, state.ageGroup, state.measure);
  const decimals = effectiveDecimals(view, isIntegerData);
  const locale = state.lang === "en" ? "en-US" : "pl-PL";
  const formatted = v.toLocaleString(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: true });
  return stripNegativeZero(formatted);
}

// Trims a CONTIGUOUS run of buckets with no real value at either END (an
// empty bucket sandwiched between two real ones stays -- that's a genuine
// gap in the data, not scale overreach, and hiding it would misrepresent
// the shape of the distribution). The outermost SURVIVING bucket on each
// side gets its edge clamped to the real domain min/max for DISPLAY only
// -- bucketIndex()/colorFor still use the original, untrimmed boundaries,
// so which bucket a real value actually renders in never changes. Shared
// by both realBuckets branches below -- SEQUENTIAL needed this just as
// much as diverging (Logarytmiczna in particular: a domain that includes
// 0, clamped to a tiny epsilon since log(0) is undefined, can spend most
// of its equal-RATIO steps on the near-empty range between that epsilon
// and the first real value, leaving several genuinely empty buckets at
// the low end -- confirmed live for "Kandydaci", 6 of 8 buckets), it just
// never had the chance to run before this was pulled out into its own
// function.
function trimEmptyEdges(real, boundaries, domain) {
  if (!domain || domain.length === 0 || real.length === 0) return real;
  const usedIndices = new Set(domain.map((v) => bucketIndex(v, boundaries)));
  let start = 0;
  while (start < real.length - 1 && !usedIndices.has(real[start].index)) start++;
  let end = real.length - 1;
  while (end > start && !usedIndices.has(real[end].index)) end--;
  const trimmed = real.slice(start, end + 1);

  trimmed[0] = { ...trimmed[0], lo: Math.min(...domain) };
  trimmed[trimmed.length - 1] = { ...trimmed[trimmed.length - 1], hi: Math.max(...domain) };
  return trimmed;
}

// Real per-bucket {color, lo, hi} triples -- lo/hi are the actual boundary
// VALUES (not screen positions), shared by both legend styles below.
// Two kinds of "not real" bucket get dropped for DIVERGING views specifically
// (SEQUENTIAL only needs the empty-edge trim, see trimEmptyEdges) -- `domain`
// optional, omitted only by the dead legendBuckets()/updateLegendContinuous()
// below, where only the zero-width check still applies:
// 1. Zero-width (lo === hi) -- a whole arm can collapse to `center` in the
//    fully-empty-domain case (see symmetricDivergingBoundaries).
// 2. Non-degenerate but EMPTY of any real value -- the narrower arm's
//    outer edge is a MIRRORED value (linearBoundariesDiverging/
//    logBoundariesDiverging's ratio branch, and symmetricDivergingBoundaries
//    generally) that can reach past every real value on that side ON
//    PURPOSE, so linear/log modes always span the exact same overall range
//    -- but a bucket nothing ever falls into just clutters the legend.
function realBuckets(view, boundaries, steps, domain) {
  if (view.kind !== "diverging") {
    const real = steps.map((c, i) => ({ color: c, lo: boundaries[i], hi: boundaries[i + 1], index: i }));
    return trimEmptyEdges(real, boundaries, domain);
  }
  // A single-bucket palette (steps.length === 1) is a THIRD, narrower
  // exception to the zero-width drop above: quantileBoundaries collapses a
  // domain with only one distinct value to a genuinely zero-width [v, v]
  // (e.g. Proporcja for a binary elected-mayor measure, where the domain
  // ends up being a single repeated ratio) -- unlike the two documented
  // cases above, there's no OTHER bucket to defer to here, so dropping it
  // leaves an empty legend for a map that's still very much rendering a
  // real color. Keeping it regardless of width is strictly better than
  // showing nothing.
  const real = [];
  for (let i = 0; i < steps.length; i++) {
    if (steps.length === 1 || boundaries[i + 1] !== boundaries[i]) real.push({ color: steps[i], lo: boundaries[i], hi: boundaries[i + 1], index: i });
  }
  return trimEmptyEdges(real, boundaries, domain);
}

// Every bucket gets EQUAL on-screen width regardless of scale mode -- the
// quantile/log/diverging boundary values are real and unevenly spaced by
// design (that's the whole point of a quantile scale), but rendering swatch
// widths proportional to that real spacing squeezed some buckets down to a
// sliver and left their tick labels overlapping their neighbors. Uniform
// widths (standard practice for quantile-scale choropleth legends) fix the
// overlap; the tick VALUES are still the real boundary values, only their
// on-screen position is now index-based, not value-proportional.
//
// PRESERVED FOR POSSIBLE REVERT (2026-07-27): this continuous-bar style was
// replaced by a block legend (legendBlockList/updateLegend/
// buildExportLegendSvg below) per user request, in favor of the "od-do"
// block convention in graficzna_prezentacja_danych_stat_s95.pdf p.95. Not
// called from anywhere now -- kept only in case the continuous style is
// wanted back. If reviving it, wire updateLegendContinuous/
// buildExportLegendSvgContinuous back into updateAll()/buildExportSvg() in
// place of the current calls.
function legendBuckets(view, boundaries, steps) {
  const real = realBuckets(view, boundaries, steps);
  const n = real.length;
  if (n === 0) return { buckets: [], ticks: [] };
  return {
    buckets: real.map((b, i) => ({ color: b.color, lo: i / n, hi: (i + 1) / n })),
    ticks: [real[0].lo, ...real.map((b) => b.hi)].map((v, i) => ({ value: v, pos: i / n })),
  };
}

// Formats one bucket's "od-do" (from-to) label following
// graficzna_prezentacja_danych_stat_s95.pdf p.95's stated convention: the
// upper bound is the real boundary value, but the LOWER bound is nudged up
// by one display-precision increment (e.g. 10,1 rather than repeating the
// previous class's 10,0) -- "zdecydowanie częściej stosuje się niewielkie
// przesunięcie wartości granicy kolejnego przedziału", the PDF's stated
// more-common practice over literally repeating shared boundary values.
// The very lowest bucket overall keeps its exact lower bound (nothing
// below it to disambiguate against).
//
// EXCEPT: if every real value actually landing in this bucket is the SAME
// number, a "lo – hi" range implies a spread that doesn't exist -- shows
// just that one value instead. Happens for genuinely discrete data with
// few distinct values (a binary 0/1 "Wybrani" measure puts every teryt at
// exactly 0 or 1, never in between) and can also happen incidentally with
// a quantile bucket that only one teryt's value occupies even when the
// domain has plenty of OTHER distinct values elsewhere. Checked directly
// against the real domain values, not by comparing formatted lo/hi strings
// -- which one that would even catch depends on incidental rounding at
// the current decimals, not on whether they're actually the same value.
function bucketRangeLabel(lo, hi, isLowest, isHighest, domain) {
  if (domain) {
    const inBucket = domain.filter((v) => v >= lo && (isHighest ? v <= hi : v < hi));
    const distinct = new Set(inBucket);
    if (distinct.size === 1) return legendValueFormat([...distinct][0]);
  }
  const view = VIEWS[state.view];
  const isIntegerData = isIntegerValuedSlice(state.variable, state.ageGroup, state.measure);
  const decimals = effectiveDecimals(view, isIntegerData);
  const increment = Math.pow(10, -decimals);
  // Integer data nudges the UPPER bound down instead of the lower bound up
  // -- bucketIndex's buckets are half-open ([lo, hi)), so a bucket's true
  // integer members are lo..hi-1 (lo..hi inclusive only for the highest
  // bucket, already handled above). Nudging lo up the way the continuous
  // case below does would visibly EXCLUDE a real, correctly-colored value
  // from its own bucket's label (a bucket [3, 9) would show "4 – 9", even
  // though a teryt with exactly 3 is genuinely in this bucket) -- fine for
  // continuous data, where the gap being glossed over is finer than the
  // display precision anyway, but a whole visible integer here. Nudging hi
  // down instead loses nothing (hi is never itself a member of a non-
  // highest bucket) and still avoids two consecutive buckets both
  // displaying the shared boundary value.
  //
  // The nudge itself is Math.ceil(hi) - 1 (the largest integer BELOW hi),
  // not "hi - increment" -- that only happens to coincide when hi sits
  // exactly on a half-integer, true for quantileBoundaries' midpoint-
  // between-distinct-values boundaries but NOT for Liniowa/Logarytmiczna's
  // boundaries, which can land anywhere (e.g. hi=1,125 under an 8-way
  // equal-width split of 0..9) -- "hi - 1" there gave 0,125, which rounds
  // to display "0" and silently implies the bucket excludes the real
  // value 1 even though it's genuinely inside [lo, 1,125). Math.ceil(hi)-1
  // is correct either way: for an exact integer hi it reduces to hi-1
  // (ceil of an integer is itself), for a fractional hi it's the true
  // largest integer strictly below it.
  if (isIntegerData) {
    const hiLabel = legendValueFormat(isHighest ? hi : Math.ceil(hi) - 1);
    return `${legendValueFormat(lo)} – ${hiLabel}`;
  }
  const loLabel = legendValueFormat(isLowest ? lo : lo + increment);
  return `${loLabel} – ${legendValueFormat(hi)}`;
}

// High-to-low ordered block list (color + range label) for the vertical
// block legend -- graficzna_prezentacja_danych_stat_s95.pdf p.95 requires
// the highest values at the TOP, lowest at the BOTTOM, so callers building
// a top-down list (both the sidebar and the SVG export) can iterate this
// array directly with no further reordering.
function legendBlockList(view, boundaries, steps, domain) {
  const real = realBuckets(view, boundaries, steps, domain);
  return real
    .map((b, i) => ({ color: b.color, label: bucketRangeLabel(b.lo, b.hi, i === 0, i === real.length - 1, domain) }))
    .reverse();
}

// One tick per color boundary (N colors -> N+1 ticks, minus any collapsed
// by legendBuckets), so every edge between two swatches has a visible
// number showing exactly where it falls -- not just the overall min/max.
// Sign (diff) or position relative to 1 (ratio) already conveys the M-vs-K
// direction, so bare numbers are enough.
// PRESERVED FOR POSSIBLE REVERT (2026-07-27) -- superseded by the block
// legend below (updateLegend). Not called from anywhere; see legendBuckets'
// comment for how to wire it back in if the continuous style is wanted again.
function updateLegendContinuous(domain) {
  const view = VIEWS[state.view];
  const scaleEl = document.getElementById("legend-scale");
  const labelsEl = document.getElementById("legend-labels");
  if (domain.length === 0) {
    scaleEl.innerHTML = "";
    labelsEl.innerHTML = "";
    return;
  }
  const { steps, boundaries } = paletteFor(domain, view);
  const { buckets, ticks } = legendBuckets(view, boundaries, steps);
  scaleEl.innerHTML = buckets
    .map((b) => `<span style="flex:none;width:${((b.hi - b.lo) * 100).toFixed(3)}%;background:${b.color}"></span>`)
    .join("");
  const n = ticks.length - 1;
  labelsEl.innerHTML = ticks
    .map((t, i) => {
      const pos = i === 0 ? "left:0" : i === n ? "right:0" : `left:${(t.pos * 100).toFixed(3)}%;transform:translateX(-50%)`;
      const label = legendValueFormat(t.value);
      // The sidebar legend is narrow -- a run of 5+ digit ticks (thousands
      // of złoty, headcounts) can overlap its neighbors at the base font
      // size, so shrink just those instead of shrinking every tick always.
      const cls = (label.match(/\d/g) || []).length > 4 ? ' class="tick-long"' : "";
      return `<span style="${pos}"${cls}>${label}</span>`;
    })
    .join("");
}

// Vertical block legend (graficzna_prezentacja_danych_stat_s95.pdf p.95):
// one rectangle per class, highest value at the top -- legendBlockList()
// already returns blocks in that order.
function updateLegend(domain) {
  const view = VIEWS[state.view];
  const blocksEl = document.getElementById("legend-blocks");
  if (domain.length === 0) {
    blocksEl.innerHTML = "";
    return;
  }
  const { steps, boundaries } = paletteFor(domain, view);
  const blocks = legendBlockList(view, boundaries, steps, domain);
  blocksEl.innerHTML = blocks
    .map((b) => `<div class="legend-block"><span class="legend-swatch" style="background:${b.color}"></span><span class="legend-range">${b.label}</span></div>`)
    .join("");
}

function updateMeta() {
  const meta = VARIABLE_META[state.variable];
  document.getElementById("variable-description").textContent = meta.meaning;
  document.getElementById("variable-source").textContent = t("source_prefix") + meta.source;
  document.getElementById("variable-access").textContent = meta.accessNote;

  const years = availableYears(state.variable).map(Number);
  const yearsStr = years.length > 1 ? `${Math.min(...years)}-${Math.max(...years)}` : String(years[0] ?? t("no_data"));
  const levelsStr = localizedLevels(meta.levels).map((o) => o.label).join(", ");
  const ageGroupsStr = meta.ageGroups.map((o) => o.label).join(", ");
  const lines = [
    `${t("label_level")}: ${levelsStr}`,
    `${t("meta_years_prefix")}: ${yearsStr}`,
    `${meta.agegroupLabel || t("label_agegroup_default")}: ${ageGroupsStr}`,
  ];
  if (meta.measures.length > 1) {
    lines.push(`${t("label_measure")}: ${meta.measures.map((o) => o.label).join(", ")}`);
  }
  document.getElementById("variable-availability").textContent = lines.join(" · ");
}

// --- Map image export (PNG/SVG) ---
// Re-projects each polygon's stored LatLngs to the CURRENT screen pixels via
// Leaflet's own map.latLngToContainerPoint -- not a snapshot of the canvas
// Leaflet actually paints with (preferCanvas above), which would need
// reverse-engineering its devicePixelRatio scaling and pane transform to
// crop correctly. Rebuilding the vector paths ourselves is what lets the
// exact same markup serve as both the .svg download and, rasterized onto a
// canvas, the .png one.
function ringToPathPoints(ring) {
  return ring.map((ll) => {
    const p = map.latLngToContainerPoint(ll);
    return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
  }).join(" L ");
}

// GeoJSON Polygon layers store latlngs 2 levels deep (array of rings);
// MultiPolygon ones store them 3 levels deep (array of polygons of rings) --
// recurse until we hit a ring (array of LatLng) rather than assuming either.
function latlngsToPathData(latlngs) {
  if (!Array.isArray(latlngs[0])) return `M ${ringToPathPoints(latlngs)} Z`;
  if (!Array.isArray(latlngs[0][0])) return latlngs.map((ring) => `M ${ringToPathPoints(ring)} Z`).join(" ");
  return latlngs.map(latlngsToPathData).join(" ");
}

function escapeXml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

// Variable name alone -- the large title over the exported map. Kept
// separate from exportFeatureParts() below so the two can use different
// font sizes/weights (title much larger) rather than living in one string.
function exportTitle() {
  return VARIABLE_META[state.variable].label;
}

// Every dimension that affects what's actually drawn, as a LIST (not a
// pre-joined string) so the caller can wrap it across as many lines as it
// needs rather than a fixed one-or-two -- this project now has variables
// with a real choice on every one of these axes (e.g. pkd_zatrudnienie's
// 24 miesiąc+miara combinations, fundusz_alimentacyjny's 6 measures), so
// the exported image needs to spell out exactly which combination is
// shown, not just the variable name. Level is ALWAYS included (even a
// single fixed level isn't obvious from the image alone once it's out of
// the app) -- age group and measure stay conditional on the variable
// actually offering a choice, same condition updateMeta() uses for its own
// sidebar line. Color scale/scope are deliberately NOT here -- see
// exportScaleSentenceLines() below, which reads as its own caption under
// the legend instead of another " · "-joined fragment up here.
// Export-only plural forms of the level labels ("Powiat" -> "Powiaty") --
// the sidebar's own "Poziom agregacji: Powiat" line (updateMeta()) is
// specifying an aggregation TYPE, singular reads correctly there, but the
// export subtitle is describing what the whole rendered map shows, where
// the plural is the natural phrasing ("Powiaty" as in "this map covers
// powiats", not one specific powiat).
const EXPORT_LEVEL_LABEL_PLURAL = { powiat: "Powiaty", gmina: "Gminy", podregion: "Podregiony", wojewodztwo: "Województwa" };
function exportFeatureParts() {
  const meta = VARIABLE_META[state.variable];
  const view = VIEWS[state.view];
  const level = meta.levels.find((o) => o.key === state.level) || meta.levels[0];
  const parts = [String(state.year), EXPORT_LEVEL_LABEL_PLURAL[level.key] ?? level.label];
  if (meta.ageGroups.length > 1) {
    const ag = meta.ageGroups.find((o) => o.key === state.ageGroup);
    if (ag) parts.push(ag.label);
  }
  if (meta.measures.length > 1) {
    const ms = meta.measures.find((o) => o.key === state.measure);
    if (ms) parts.push(ms.label);
  }
  // Same rule the two dimensions above already follow: name it only where
  // there was a choice to make. A totalOnly measure offers Ogółem and
  // nothing else, and its own label already says what the number is, so
  // "% spółek bez kobiet w zarządzie · Ogółem" just pads the subtitle.
  // Deliberately keyed on the flag rather than on "only one view applies",
  // which would also strip Kobiety from the women-only variables
  // (mammografia, cytologia, absencje's pregnancy chapter) -- there the
  // view label is the only thing saying whose number it is.
  if (!isTotalOnlyMeasure(meta, state.measure)) parts.push(view.label);
  parts.push(meta.source);
  return parts;
}

// Plain-language description of the color scale, meant to sit under the
// legend in the exported image (not up in exportFeatureParts() -- this
// reads as a caption for the legend specifically, not another item in the
// variable/year/measure list). COLOR_SCALES/SCALE_SCOPES (used elsewhere
// for the sidebar's own button labels) are noun phrases, not grammatically
// adjectives agreeing with "Skala" (feminine) -- "Skala Kwantyle" wouldn't
// parse as Polish, so this needs its own adjective forms rather than
// reusing those labels directly.
const EXPORT_SCALE_ADJ = { linear: "liniowa", log: "logarytmiczna", quantile: "kwantylowa" };
// Only linear has a parenthetical qualifier -- log/quantile scales don't
// need one, so this is null for those rather than an empty string (callers
// check truthiness to decide whether a middle line exists at all).
const EXPORT_SCALE_ADJ_PAREN = { linear: "(równe przedziały)", log: null, quantile: null };
// "all" is two lines ("wspólna dla wszystkich" / "dostępnych lat") -- as one
// line it ran past the legend panel's own width and got cropped at the
// canvas edge (no wrapping happens after this point, see the fixed-break-
// points comment below).
const EXPORT_SCALE_SCOPE_PHRASE = { year: ["dla danego roku"], all: ["wspólna dla wszystkich", "dostępnych lat"] };
// Returns the description as an ARRAY of lines with fixed, deliberate break
// points ("Skala liniowa" / "(równe przedziały)" / "dla danego roku") --
// always broken this way regardless of whether a shorter combination would
// fit on fewer lines, per explicit user request, rather than word-wrapping
// reactively only when a single joined line overflows the panel width.
// English mirrors the exact same "bare adjective, paren on its own line"
// shape as the Polish branch below (see EXPORT_SCALE_ADJ's own comment for
// why it's not just COLOR_SCALES' already-combined button text) -- i18n.js's
// export_scale_linear/log/quantile are deliberately paren-free for the same
// reason EXPORT_SCALE_ADJ is.
const EXPORT_SCALE_KEY_EN = { linear: "export_scale_linear", log: "export_scale_log", quantile: "export_scale_quantile" };
function exportScaleSentenceLines() {
  if (state.lang === "en") {
    const lines = [`${t("export_scale_prefix")} ${t(EXPORT_SCALE_KEY_EN[state.colorScale])}`];
    if (state.colorScale === "linear") lines.push(t("export_scale_linear_paren"));
    lines.push(...(state.colorScaleScope === "all" ? [t("export_scope_all_line1"), t("export_scope_all_line2")] : [t("export_scope_year_line")]));
    return lines;
  }
  const lines = [`${t("export_scale_prefix")} ${EXPORT_SCALE_ADJ[state.colorScale]}`];
  const paren = EXPORT_SCALE_ADJ_PAREN[state.colorScale];
  if (paren) lines.push(paren);
  lines.push(...EXPORT_SCALE_SCOPE_PHRASE[state.colorScaleScope]);
  return lines;
}

function exportFileBaseName() {
  const slug = `${VARIABLE_META[state.variable].label}_${state.view}_${state.year}`
    .toLowerCase()
    .replace(/[^a-z0-9ąćęłńóśźż]+/gi, "_")
    .replace(/^_+|_+$/g, "");
  return `mapa_${slug}`;
}

const EXPORT_PAD_X = 20;
// Credit bar (2026-07-27: moved between the subtitle and the map -- was
// flush against the map's bottom edge before the legend moved beside the
// map instead of below it).
const EXPORT_CREDIT_H = 26;
const EXPORT_SCALE_SENTENCE_LINE_H = 18; // one WRAPPED line describing the color scale, in the legend panel beside the map
const EXPORT_TITLE_PAD_TOP = 22;
const EXPORT_TITLE_PAD_BOTTOM = 10;
const EXPORT_FEATURES_LINE_H = 24; // one line of the year/level/measure/.../source text
const EXPORT_FEATURES_PAD_BOTTOM = 16;
// Legend panel now sits beside the map (2026-07-27) instead of below it, so
// the exported image is wider rather than taller. Its width is sized to its
// own content (exportLegendBlockWidth/scale-sentence line widths in
// buildExportSvg), clamped to this range -- a FIXED width (originally 300)
// left a lot of dead space to the right of the legend for most variables,
// since the widest label this map ever shows is much wider than most.
const EXPORT_LEGEND_GAP = 24; // gap between the map's right edge and the legend panel
const EXPORT_LEGEND_PANEL_MIN_W = 160;
const EXPORT_LEGEND_PANEL_MAX_W = 320;
const EXPORT_LEGEND_SCALE_GAP = 14; // gap between the last swatch row and the wrapped scale sentence below it

// A long title, or a long source citation among exportFeatureParts() (e.g.
// "Narodowy Spis Powszechny Ludności i Mieszkań 2021 (BDL GUS)"), can push
// past the map's width -- an SVG root clips to its viewBox by default, so
// an unfitted line would just be silently cut off rather than visibly
// overflow. Shrinks first, then wrapParts() above spreads the features
// list across as many lines as it needs at that size.
function measureTextWidth(text, fontSize, fontFamily = "system-ui, sans-serif") {
  const ctx = measureTextWidth._ctx || (measureTextWidth._ctx = document.createElement("canvas").getContext("2d"));
  ctx.font = `${fontSize}px ${fontFamily}`;
  return ctx.measureText(text).width;
}

function fitFontSize(text, baseSize, minSize, maxWidth) {
  const w = measureTextWidth(text, baseSize);
  if (w <= maxWidth) return baseSize;
  return Math.max(minSize, baseSize * (maxWidth / w));
}

// Greedily packs `parts` (joined with `separator`) onto as many lines as
// needed to fit maxWidth, instead of a fixed one-or-two -- exportFeatureParts()
// can return up to 7 parts (year/level/ageGroup/measure/view/scale/scope/
// source), more than a single midpoint-split could ever fit even at the
// font-size floor. A single part wider than maxWidth on its own (e.g. a
// long source citation) still just overflows its own line -- fitFontSize
// already shrunk the font as far as it reasonably can before this runs.
// `separator` defaults to " · " (the features-list convention); accepts any
// separator a future caller needs to wrap a differently-joined list.
function wrapParts(parts, fontSize, maxWidth, separator = " · ") {
  const lines = [];
  let current = [];
  for (const part of parts) {
    const candidate = [...current, part].join(separator);
    if (current.length > 0 && measureTextWidth(candidate, fontSize) > maxWidth) {
      lines.push(current.join(separator));
      current = [part];
    } else {
      current.push(part);
    }
  }
  if (current.length > 0) lines.push(current.join(separator));
  return lines;
}

// PRESERVED FOR POSSIBLE REVERT (2026-07-27) -- superseded by the vertical
// block legend below (buildExportLegendSvg), to match the sidebar's own
// switch (see legendBuckets' comment). Not called from anywhere now.
function buildExportLegendSvgContinuous(x, y, width, textColor) {
  const view = VIEWS[state.view];
  const { steps, boundaries } = paletteFor(lastDomain, view);
  const { buckets, ticks } = legendBuckets(view, boundaries, steps);
  const swatchH = 16;
  let out = buckets
    .map((b) => `<rect x="${(x + b.lo * width).toFixed(1)}" y="${y}" width="${((b.hi - b.lo) * width).toFixed(1)}" height="${swatchH}" fill="${b.color}" />`)
    .join("");
  const tickY = y + swatchH + 16;
  const n = ticks.length - 1;
  out += ticks
    .map((t, i) => {
      const tx = x + t.pos * width;
      const anchor = i === 0 ? "start" : i === n ? "end" : "middle";
      const label = legendValueFormat(t.value);
      const fontSize = (label.match(/\d/g) || []).length > 4 ? 10 : 12;
      return `<text x="${tx.toFixed(1)}" y="${tickY}" font-size="${fontSize}" font-family="system-ui, sans-serif" fill="${textColor}" text-anchor="${anchor}">${escapeXml(label)}</text>`;
    })
    .join("");
  return out;
}

const EXPORT_LEGEND_SWATCH_W = 46;
const EXPORT_LEGEND_SWATCH_H = 22;
const EXPORT_LEGEND_ROW_GAP = 5;
const EXPORT_LEGEND_LABEL_PAD = 10; // between swatch and its range label

// How tall the vertical block legend will be for the CURRENT view/domain --
// buildExportSvg needs this before it can lay out everything below the
// legend (scale sentence, total canvas height), so it's split out from the
// drawing function itself rather than measured after the fact.
function exportLegendBlockCount() {
  if (lastDomain.length === 0) return 0; // e.g. life_expectancy's "Ogółem" (hasTotal: false) -- no real value anywhere
  const view = VIEWS[state.view];
  const { steps, boundaries } = paletteFor(lastDomain, view);
  return legendBlockList(view, boundaries, steps, lastDomain).length;
}

function exportLegendHeight(n) {
  if (n === 0) return 0; // e.g. life_expectancy's "Ogółem" (hasTotal: false) -- no real value anywhere
  return n * EXPORT_LEGEND_SWATCH_H + (n - 1) * EXPORT_LEGEND_ROW_GAP;
}

// How wide the swatch+label blocks actually need to be for the CURRENT
// view/domain, at the same 13px label font buildExportLegendSvg draws with
// -- buildExportSvg needs this to size the legend panel to its real content
// instead of a fixed width that left dead space for most variables (most
// range labels are much narrower than the widest ones this map ever shows).
function exportLegendBlockWidth() {
  if (lastDomain.length === 0) return 0;
  const view = VIEWS[state.view];
  const { steps, boundaries } = paletteFor(lastDomain, view);
  const blocks = legendBlockList(view, boundaries, steps, lastDomain);
  if (blocks.length === 0) return 0;
  const maxLabelW = Math.max(...blocks.map((b) => measureTextWidth(b.label, 13)));
  return EXPORT_LEGEND_SWATCH_W + EXPORT_LEGEND_LABEL_PAD + maxLabelW;
}

// Vertical block legend (graficzna_prezentacja_danych_stat_s95.pdf p.95),
// matching the sidebar's own style -- highest value at the top. Left-aligned
// at `x` (2026-07-27: legend moved beside the map into its own side panel,
// so it no longer needs to center itself within a wider shared-width block
// the way the old below-the-map layout did).
function buildExportLegendSvg(x, y, textColor) {
  if (lastDomain.length === 0) return ""; // e.g. life_expectancy's "Ogółem" (hasTotal: false) -- no real value anywhere
  const view = VIEWS[state.view];
  const { steps, boundaries } = paletteFor(lastDomain, view);
  const blocks = legendBlockList(view, boundaries, steps, lastDomain);
  if (blocks.length === 0) return "";
  const rowH = EXPORT_LEGEND_SWATCH_H + EXPORT_LEGEND_ROW_GAP;
  return blocks
    .map((b, i) => {
      const by = y + i * rowH;
      const rect = `<rect x="${x.toFixed(1)}" y="${by.toFixed(1)}" width="${EXPORT_LEGEND_SWATCH_W}" height="${EXPORT_LEGEND_SWATCH_H}" fill="${b.color}" stroke="${BORDER_COLOR}" stroke-width="0.75" />`;
      const labelX = x + EXPORT_LEGEND_SWATCH_W + EXPORT_LEGEND_LABEL_PAD;
      const labelY = by + EXPORT_LEGEND_SWATCH_H / 2 + 4;
      const text = `<text x="${labelX.toFixed(1)}" y="${labelY.toFixed(1)}" font-size="13" font-family="system-ui, sans-serif" fill="${textColor}">${escapeXml(b.label)}</text>`;
      return rect + text;
    })
    .join("");
}

// pixelScale only widens the <svg> width/height attributes, not the
// viewBox -- everything is authored in one consistent coordinate space, and
// the higher-resolution PNG export just asks the browser to rasterize that
// same markup at a larger physical size (crisp text/lines, no upscaling blur).
// How much of the map container is actually blank margin around Poland's
// shape (kept on-screen for pan/zoom affordance, useless in a static
// export) -- min/max screen Y only need the geometry's north/south
// extremes (not every vertex), since Web Mercator Y is monotonic in
// latitude regardless of longitude; same idea for X and west/east.
const EXPORT_CROP_PAD_Y = 12;
const EXPORT_CROP_PAD_X = 12;
function buildExportSvg({ pixelScale = 1 } = {}) {
  const mapEl = document.getElementById("map");
  const fullMapW = mapEl.clientWidth;
  const fullMapH = mapEl.clientHeight;

  const bounds = geoLayer.getBounds();
  const centerLat = bounds.getCenter().lat;
  const centerLng = bounds.getCenter().lng;
  const shapeTopY = map.latLngToContainerPoint([bounds.getNorth(), centerLng]).y;
  const shapeBottomY = map.latLngToContainerPoint([bounds.getSouth(), centerLng]).y;
  const shapeLeftX = map.latLngToContainerPoint([centerLat, bounds.getWest()]).x;
  const shapeRightX = map.latLngToContainerPoint([centerLat, bounds.getEast()]).x;
  const cropTop = Math.max(0, shapeTopY - EXPORT_CROP_PAD_Y);
  const cropBottom = Math.min(fullMapH, shapeBottomY + EXPORT_CROP_PAD_Y);
  const cropLeft = Math.max(0, shapeLeftX - EXPORT_CROP_PAD_X);
  const cropRight = Math.min(fullMapW, shapeRightX + EXPORT_CROP_PAD_X);
  const mapH = cropBottom - cropTop;
  const mapW = cropRight - cropLeft;

  // Legend panel width is sized to its own content (swatch+label blocks,
  // scale-sentence lines) rather than a fixed constant, clamped to a
  // sensible range -- computed BEFORE totalW since none of this depends on
  // header layout, only on the current view/domain. The scale description
  // always breaks at the same fixed points ("Skala liniowa" / "(równe
  // przedziały)" / "dla danego roku") regardless of whether a shorter
  // combination would fit on fewer lines -- see exportScaleSentenceLines()
  // -- rather than word-wrapping reactively only when it overflows.
  const legendBlockWidth = exportLegendBlockWidth();
  const scaleSentenceLines = exportScaleSentenceLines();
  const longestScaleLine = scaleSentenceLines.reduce((a, b) => (measureTextWidth(b, 13) > measureTextWidth(a, 13) ? b : a));
  const scaleLineWidthAtFullSize = measureTextWidth(longestScaleLine, 13);
  const legendPanelW = Math.min(EXPORT_LEGEND_PANEL_MAX_W, Math.max(EXPORT_LEGEND_PANEL_MIN_W, legendBlockWidth, scaleLineWidthAtFullSize));
  const scaleSentenceFontSize = fitFontSize(longestScaleLine, 13, 11, legendPanelW);

  // Total canvas width is known up front -- title/subtitle/credit are
  // centered and sized against this full width, not just the map's own
  // column, per explicit user request that they span the whole exported
  // image including the legend panel beside it.
  const totalW = mapW + EXPORT_LEGEND_GAP + legendPanelW;
  const availW = totalW - EXPORT_PAD_X * 2;

  const creditText = t("export_watermark");
  const creditFontSize = fitFontSize(creditText, 12, 9, availW);

  // Title: the variable name alone, large, centered over the whole image.
  const titleText = exportTitle();
  const titleFontSize = fitFontSize(titleText, 26, 18, availW);
  const titleH = EXPORT_TITLE_PAD_TOP + titleFontSize + EXPORT_TITLE_PAD_BOTTOM;

  // Features: every dimension that affects what's actually drawn (year,
  // level, age group/measure if the variable offers a choice, view, color
  // scale + scope, source) -- wrapped across as many lines as it needs.
  // Shrunk only as far as the single LONGEST part requires, not the whole
  // joined list, since wrapping (not shrinking) is what absorbs the rest.
  const featureParts = exportFeatureParts();
  const longestPart = featureParts.reduce((a, b) => (measureTextWidth(b, 16) > measureTextWidth(a, 16) ? b : a));
  const featuresFontSize = fitFontSize(longestPart, 16, 12, availW);
  const featureLines = wrapParts(featureParts, featuresFontSize, availW);
  const featuresH = featureLines.length * EXPORT_FEATURES_LINE_H + EXPORT_FEATURES_PAD_BOTTOM;

  // Credit bar sits between the subtitle (features) and the map itself
  // (2026-07-27), rather than below the map -- mapY is the map's own top,
  // used both for the polys transform and to vertically center the legend
  // panel against the map's own height.
  const headerH = titleH + featuresH;
  const mapY = headerH + EXPORT_CREDIT_H;

  // Legend panel sits beside the map (2026-07-27) instead of below it --
  // width/scale-sentence sizing already computed above, before totalW.
  const legendX = mapW + EXPORT_LEGEND_GAP;
  const legendBlockCount = exportLegendBlockCount();
  const legendSwatchesH = exportLegendHeight(legendBlockCount);
  const scaleSentenceGap = legendSwatchesH > 0 ? EXPORT_LEGEND_SCALE_GAP : 0;
  const legendPanelH = legendSwatchesH + scaleSentenceGap + scaleSentenceLines.length * EXPORT_SCALE_SENTENCE_LINE_H;
  // Legend panel is vertically centered against the MAP's own height (not
  // the whole canvas) -- per explicit user request. Clamped to mapY so an
  // unusually tall panel (many quantile buckets + a long scope phrase)
  // never renders above the map's own top.
  const legendY = mapY + Math.max(0, (mapH - legendPanelH) / 2);
  const scaleSentenceY0 = legendY + legendSwatchesH + scaleSentenceGap;

  const totalH = Math.max(mapY + mapH, legendY + legendPanelH);

  // Resolved to concrete hex/rgb here, not left as var(--x) -- the exported
  // file has no stylesheet of its own to resolve custom properties against,
  // so it has to bake in whichever theme (light/dark) is active right now.
  const cs = getComputedStyle(document.documentElement);
  const pageColor = cs.getPropertyValue("--page").trim();
  const surfaceColor = cs.getPropertyValue("--surface-1").trim();
  const textColor = cs.getPropertyValue("--text-primary").trim();

  let polys = "";
  const exportBorder = borderStyleFor(state.level);
  geoLayer.eachLayer((layer) => {
    const fill = layer.options.fillColor || MISSING_COLOR;
    polys += `<path d="${latlngsToPathData(layer.getLatLngs())}" fill="${fill}" fill-rule="evenodd" stroke="${BORDER_COLOR}" stroke-width="${exportBorder.weight}" stroke-opacity="${exportBorder.opacity}" />`;
  });

  const titleSvg = `<text x="${totalW / 2}" y="${EXPORT_TITLE_PAD_TOP + titleFontSize}" font-size="${titleFontSize.toFixed(1)}" font-weight="600" font-family="system-ui, sans-serif" fill="${textColor}" text-anchor="middle">${escapeXml(titleText)}</text>`;
  const featuresSvg = featureLines
    .map((line, i) => `<text x="${totalW / 2}" y="${titleH + EXPORT_FEATURES_LINE_H * 0.75 + i * EXPORT_FEATURES_LINE_H}" font-size="${featuresFontSize.toFixed(1)}" font-family="system-ui, sans-serif" fill="${textColor}" text-anchor="middle">${escapeXml(line)}</text>`)
    .join("");

  const creditSvg = `<rect x="0" y="${headerH}" width="${totalW}" height="${EXPORT_CREDIT_H}" fill="${surfaceColor}" />
    <text x="${totalW / 2}" y="${headerH + EXPORT_CREDIT_H / 2 + 4}" font-size="${creditFontSize.toFixed(1)}" font-family="system-ui, sans-serif" fill="${textColor}" text-anchor="middle">${escapeXml(creditText)}</text>`;

  const legendSvg = buildExportLegendSvg(legendX, legendY, textColor);
  const scaleSentenceSvg = scaleSentenceLines
    .map((line, i) => `<text x="${legendX}" y="${scaleSentenceY0 + i * EXPORT_SCALE_SENTENCE_LINE_H + 11}" font-size="${scaleSentenceFontSize.toFixed(1)}" font-family="system-ui, sans-serif" fill="${textColor}">${escapeXml(line)}</text>`)
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(totalW * pixelScale)}" height="${Math.round(totalH * pixelScale)}" viewBox="0 0 ${totalW} ${totalH}">
    <rect x="0" y="0" width="${totalW}" height="${totalH}" fill="${pageColor}" />
    ${titleSvg}
    ${featuresSvg}
    ${creditSvg}
    <g transform="translate(${(-cropLeft).toFixed(1)}, ${(mapY - cropTop).toFixed(1)})">${polys}</g>
    ${legendSvg}
    ${scaleSentenceSvg}
  </svg>`;
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function exportMapSvg() {
  const svg = buildExportSvg({ pixelScale: 1 });
  downloadBlob(`${exportFileBaseName()}.svg`, new Blob([svg], { type: "image/svg+xml" }));
}

// Rasterizes the same SVG markup via an off-DOM <img> + <canvas> -- no extra
// dependency, and since every resource inside the SVG is inline (no external
// images/fonts), the canvas is never tainted and toBlob() works normally.
function exportMapPng() {
  const svg = buildExportSvg({ pixelScale: 2 });
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
  const img = new Image();
  img.onload = () => {
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    canvas.getContext("2d").drawImage(img, 0, 0);
    URL.revokeObjectURL(url);
    canvas.toBlob((blob) => downloadBlob(`${exportFileBaseName()}.png`, blob), "image/png");
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    showError(t("err_png_failed"));
  };
  img.src = url;
}

// Same off-DOM <img> + <canvas> rasterization as exportMapPng, but returns
// the raw pixels (for feeding into encodeGif, see gif-encoder.js) instead
// of downloading a single PNG.
function rasterizeSvgToImageData(svgString) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([svgString], { type: "image/svg+xml;charset=utf-8" }));
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      resolve(ctx.getImageData(0, 0, canvas.width, canvas.height));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("rasterization failed"));
    };
    img.src = url;
  });
}

// "Pobierz dynamiczną mapę zmian": one frame per year in the chosen range
// (this variable's own available years, intersected with [from, to]),
// same variable/ageGroup/measure/view for every frame, ALL sharing the
// SAME color scale -- only possible because colorScaleScope "all" already
// computes one domain pooled across every year (see currentDomain()), so
// simply re-rendering each year under that fixed scope gives directly
// comparable colors frame to frame. The button is only enabled in that
// scope (see syncGifExportPanel) so this never runs under "year" scope,
// where each frame would silently get its own incomparable scale.
async function exportChangeGif() {
  if (state.colorScaleScope !== "all") {
    showError(t("err_gif_needs_common_scale"));
    return;
  }
  const fromYear = Number(document.getElementById("gif-year-from").value);
  const toYear = Number(document.getElementById("gif-year-to").value);
  const years = availableYears(state.variable, state.ageGroup, state.measure)
    .map(Number)
    .filter((y) => y >= Math.min(fromYear, toYear) && y <= Math.max(fromYear, toYear));
  if (years.length === 0) {
    showError(t("err_gif_no_years"));
    return;
  }

  const btn = document.getElementById("gif-export-btn");
  const originalYear = state.year;
  btn.disabled = true;
  try {
    const frames = [];
    let width = null, height = null;
    for (let i = 0; i < years.length; i++) {
      showLoading(t("loading_gif_frame", years[i], i + 1, years.length));
      state.year = years[i];
      await updateAll();
      const svg = buildExportSvg({ pixelScale: 1 });
      const imageData = await rasterizeSvgToImageData(svg);
      if (width === null) {
        width = imageData.width;
        height = imageData.height;
      }
      frames.push(imageData.data);
    }

    showLoading(t("loading_gif_encoding"));
    // Give the "Kodowanie GIF-a..." message a chance to actually paint --
    // encodeGif's quantization+LZW loop runs synchronously and can take a
    // couple of seconds, which would otherwise block the frame that draws
    // it. A plain setTimeout, NOT requestAnimationFrame -- rAF callbacks
    // are suspended entirely whenever the tab/pane isn't actually visible
    // (backgrounded tab, minimized window), which would hang this forever
    // instead of just skipping the paint; setTimeout still fires either way.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const gifBytes = encodeGif({ width, height, frames, delayCentiseconds: 100, loop: 0 });
    downloadBlob(`${exportFileBaseName()}_zmiany_${years[0]}_${years[years.length - 1]}.gif`, new Blob([gifBytes], { type: "image/gif" }));
    hideLoading();
  } catch (err) {
    hideLoading();
    showError(t("err_gif_failed") + err.message);
  } finally {
    state.year = originalYear;
    btn.disabled = false;
    await updateAll();
  }
}

// Guards against overlapping selections: if the variable changes again (e.g.
// picking a new Temat right after a slow Zmienna switch) before an in-flight
// loadVariable() resolves, the earlier call's continuation must not be
// allowed to overwrite state with its now-stale target. Found for real:
// rapid automated switching left the UI on an entirely different variable
// than the one actually selected, with a URL/state mismatch to match.
let variableRequestSeq = 0;

async function selectVariable(requested) {
  const seq = ++variableRequestSeq;
  showLoading(t("loading_data"));
  const meta = VARIABLE_META[requested];
  try {
    // loadBoundaries only fetches+caches -- it doesn't touch the map, so it's
    // safe to run even if this call ends up superseded. Only actually
    // switching the rendered layer (below) needs the seq guard.
    await Promise.all([loadVariable(requested), loadBoundaries(meta.levels[0].key)]);
  } catch (err) {
    if (seq !== variableRequestSeq) return; // superseded by a newer selection
    showError(t("err_load_failed") + err.message);
    return;
  }
  if (seq !== variableRequestSeq) return; // superseded by a newer selection
  // Switch the map's boundary layer only if this variable actually needs a
  // different level -- guarded by seq too, so a slower, now-stale call can
  // never clobber a newer call's already-rendered level.
  if (meta.levels[0].key !== currentLevel) {
    renderBoundaries(loadedBoundaries[meta.levels[0].key], meta.levels[0].key);
    currentLevel = meta.levels[0].key;
    document.getElementById("search-input").value = "";
    document.getElementById("search-results").innerHTML = "";
  }
  state.variable = requested;
  hideLoading();
  // Reset to the new variable's default dimensions rather than keeping
  // stale keys from the previous variable that might not exist here --
  // year included: syncYearSlider() below only resets state.year when it's
  // null or invalid for the new variable, so without this a year that
  // happens to ALSO exist for the new variable would carry over instead of
  // landing on ITS most recent year (the actual desired default whenever a
  // variable is freshly selected).
  state.level = meta.levels[0].key;
  state.ageGroup = meta.ageGroups[0].key;
  state.measure = meta.measures[0].key;
  state.year = null;
  state.colorScaleScope = defaultColorScaleScope(requested);
  state.view = defaultView(requested);
  document.getElementById("topic-select").value = meta.topic;
  populateVariableOptions(meta.topic);
  document.getElementById("variable-select").value = state.variable;
  buildDimensionSelectors();
  buildScaleScopeButtons();
  buildViewButtons();
  syncYearSlider();
  updateMeta();
  updateMapAttribution();
  updateAll();
}

// Polish collation (ą/ć/ł/ń/ó/ś/ź/ż sort where a Pole expects them, not by
// raw code point) -- used everywhere a topic or variable list is built, so
// "Temat" and "Zmienna" are alphabetical in every panel (map sidebar,
// download panel, correlation tool), not just insertion order.
const PL_COLLATOR = new Intl.Collator("pl");

function topicsInUse() {
  // "inne" (see TOPICS in variables.js) is a deliberate exception to the
  // alphabetical order every other topic follows -- a catch-all belongs at
  // the end of the list, not wherever its label would alphabetically fall.
  return [...new Set(Object.values(VARIABLE_META).map((v) => v.topic))].sort((a, b) => {
    if (a === "inne") return 1;
    if (b === "inne") return -1;
    return PL_COLLATOR.compare(TOPICS[a], TOPICS[b]);
  });
}

function variablesInTopic(topic) {
  return Object.keys(VARIABLE_META)
    .filter((k) => VARIABLE_META[k].topic === topic)
    .sort((a, b) => PL_COLLATOR.compare(VARIABLE_META[a].label, VARIABLE_META[b].label));
}

function populateVariableOptions(topic) {
  const select = document.getElementById("variable-select");
  const keys = variablesInTopic(topic);
  select.innerHTML = keys.map((k) => `<option value="${k}">${VARIABLE_META[k].label}</option>`).join("");
}

// Both use `.onchange =` (property assignment, replaces any previous
// handler) rather than `.addEventListener` -- makes both functions safe to
// call again later purely to relabel their <option> text on a language
// toggle (see switchLanguage()) without stacking a second handler on top of
// the one from the first call at init().
function buildTopicSelect() {
  const select = document.getElementById("topic-select");
  select.innerHTML = topicsInUse().map((k) => `<option value="${k}">${TOPICS[k]}</option>`).join("");
  select.value = VARIABLE_META[state.variable].topic;
  select.onchange = () => {
    populateVariableOptions(select.value);
    const firstVar = Object.keys(VARIABLE_META).find((k) => VARIABLE_META[k].topic === select.value);
    selectVariable(firstVar);
  };
}

function buildVariableSelect() {
  populateVariableOptions(VARIABLE_META[state.variable].topic);
  const select = document.getElementById("variable-select");
  select.value = state.variable;
  select.onchange = () => selectVariable(select.value);
}

// Keeps the year slider's min/max in sync with whatever the current
// variable actually covers (e.g. 2022-2025 for E8, a single fixed year for
// labor force activity) instead of always showing the full 2003-2025 range
// regardless of variable. Defaults to the most recent available year
// whenever the current one isn't valid for this variable (including on
// first load, where state.year starts unset).
//
// The track spans literal min..max, not one evenly-spaced step per year, so
// a gap between available years (e.g. a series that resumes after a break:
// ...2014, 2018, 2024) takes proportionally more of the track than a
// one-year gap -- see buildYearSlider's 'input' handler, which snaps
// wherever the thumb gets dragged onto the nearest ACTUAL year.
function syncYearSlider() {
  const years = availableYears(state.variable, state.ageGroup, state.measure).map(Number);
  if (years.length === 0) return;
  const slider = document.getElementById("year-slider");
  if (state.year === null || !years.includes(state.year)) {
    state.year = Math.max(...years);
  }
  if (years.length === 1) {
    // min/max/value all equal would leave the native thumb position
    // browser-dependent -- give the track real span and park the value
    // dead center instead, for a consistent, obviously-disabled look.
    slider.min = 0;
    slider.max = 2;
    slider.value = 1;
  } else {
    slider.min = Math.min(...years);
    slider.max = Math.max(...years);
    slider.step = "any";
    slider.value = state.year;
  }
  slider.disabled = years.length <= 1;
  document.getElementById("year-value").textContent = state.year;
  syncGifExportPanel(years);
}

// Populates the "Pobierz dynamiczną mapę zmian" year-range selects with
// the CURRENT variable's own available years (same list syncYearSlider
// itself uses, always ascending), preserving a previously-chosen from/to
// where it's still valid for the new variable, defaulting to the full
// range otherwise. Also toggles the whole panel's enabled state -- a
// multi-year GIF only makes sense with ONE shared color scale across every
// frame, which is exactly what colorScaleScope "all" already computes;
// "year" scope gives each frame its OWN scale, making color meaningless
// (and misleading) to compare across frames.
function syncGifExportPanel(years) {
  const group = document.getElementById("gif-export-group");
  const fromSelect = document.getElementById("gif-year-from");
  const toSelect = document.getElementById("gif-year-to");
  const btn = document.getElementById("gif-export-btn");

  const prevFrom = fromSelect.value;
  const prevTo = toSelect.value;
  const optionsHtml = years.map((y) => `<option value="${y}">${y}</option>`).join("");
  fromSelect.innerHTML = optionsHtml;
  toSelect.innerHTML = optionsHtml;
  fromSelect.value = years.includes(Number(prevFrom)) ? prevFrom : String(years[0]);
  toSelect.value = years.includes(Number(prevTo)) ? prevTo : String(years[years.length - 1]);

  const enabled = state.colorScaleScope === "all" && years.length > 1;
  group.classList.toggle("disabled", !enabled);
  fromSelect.disabled = !enabled;
  toSelect.disabled = !enabled;
  btn.disabled = !enabled;
}

function buildViewButtons() {
  const container = document.getElementById("view-buttons");
  container.innerHTML = "";
  for (const key in VIEWS) {
    const btn = document.createElement("button");
    btn.textContent = VIEWS[key].label;
    btn.dataset.viewKey = key;
    btn.className = key === state.view ? "active" : "";
    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      state.view = key;
      [...container.children].forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      updateAll();
    });
    container.appendChild(btn);
  }
  updateViewAvailability();
}

function buildScaleButtons() {
  const container = document.getElementById("scale-buttons");
  container.innerHTML = "";
  for (const key in COLOR_SCALES) {
    const btn = document.createElement("button");
    btn.textContent = COLOR_SCALES[key];
    btn.className = key === state.colorScale ? "active" : "";
    btn.addEventListener("click", () => {
      state.colorScale = key;
      [...container.children].forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      updateAll();
    });
    container.appendChild(btn);
  }
}

// Rebuilt (not just re-styled) on every variable change, same as
// buildScaleButtons would need to be if colorScale ever got a per-variable
// default -- keeps this in sync whether colorScaleScope changed via a
// variable-switch default, a URL param, or a direct click.
function buildScaleScopeButtons() {
  const container = document.getElementById("scale-scope-buttons");
  container.innerHTML = "";
  for (const key in SCALE_SCOPES) {
    const btn = document.createElement("button");
    btn.textContent = SCALE_SCOPES[key];
    btn.className = key === state.colorScaleScope ? "active" : "";
    btn.addEventListener("click", () => {
      state.colorScaleScope = key;
      [...container.children].forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      syncYearSlider(); // also refreshes the GIF export panel's enabled state, see syncGifExportPanel
      updateAll();
    });
    container.appendChild(btn);
  }
}

// "Ogółem" reads d.t, which is deliberately null for combinations where a
// combined-group total/median can't be correctly derived (E8's median
// measure, labor force's 15-24 age group -- see hasTotal in variables.js).
// Selecting it there silently shows "no data" everywhere with no obvious
// cause, so disable the button and steer away from it instead.
// Pulled out as a pure function (not just reading `state`) so the
// correlation tool can ask the same question per-axis, independent of
// whatever's currently on the map.
function hasTotalFor(meta, ageGroup, measure) {
  const ageGroupOpt = meta.ageGroups.find((o) => o.key === ageGroup);
  const measureOpt = meta.measures.find((o) => o.key === measure);
  return (ageGroupOpt?.hasTotal ?? true) && (measureOpt?.hasTotal ?? true);
}

// Measures ending "_per100k" (see etl/add_derived_measures.py) are already a
// population-adjusted rate, and measures ending "_udzial" (see
// etl/build_szkolnictwo_ponadpodstawowe.py) are already a share split by sex
// (technika/licea ogólnokształcące/branżowe I st.'s share of their own
// combined total, computed separately for k and m) -- %kobiet/%mężczyzn
// would divide two such already-derived numbers rather than two raw
// headcounts, not the same meaningful "share of a count" computation
// sharesMeaningful was designed for. Deliberately a DIFFERENT suffix than
// "_odsetek" (stan_cywilny_nsp/pkd_zatrudnienie's composition-of-a-whole
// share, where %kobiet/%mężczyzn stays meaningful and must keep working) --
// name kept as "isRateMeasure" for now despite covering three suffixes,
// since every caller already routes through this one function; splitting
// the name isn't worth it for what's still a single boolean gate. Measures
// ending "_srednia" (e.g. jednorazowe_odszkodowania's "wysokosc_srednia")
// are an average value (zł per payout), not a headcount -- %kobiet of an
// average is meaningless the same way wynagrodzenia's mean/median measures
// are (those instead set sharesMeaningful: false for the whole variable,
// since ALL their measures are averages; "_srednia" covers variables that
// mix a real count measure with an average one, like this one's "liczba"
// alongside "wysokosc_srednia"). Checked in addition to (not instead of) the
// variable-level sharesMeaningful flag, in both the map's own view buttons
// and the correlation tool's per-axis view list.
function isRateMeasure(measure) {
  return measure.endsWith("_per100k") || measure.endsWith("_udzial") || measure.endsWith("_srednia") || measure.endsWith("_na_pracujacego");
}

// Single source of truth for "does %kobiet/%mężczyzn make sense here" --
// the map's own view buttons, the correlation tool's per-axis view list, and
// the CSV export panel all need the exact same gate; written once here so a
// future change to either half of the check (sharesMeaningful or
// isRateMeasure) can't drift between call sites the way three independent
// copies of this expression eventually would. Named distinctly from the
// local `sharesOk` variable each of those call sites assigns its result to.
// The opposite special case to isRateMeasure's "_udzial": a measure whose k
// and m are complementary shares of ONE whole, summing to 100 (KRS's
// "Średnio w spółce" -- the mean female share across a county's companies,
// with the male share being its mirror image). Two consequences, both
// handled below:
//   - %kobiet/%mężczyzn ARE meaningful here, despite the "_udzial" suffix
//     isRateMeasure matches. szkolnictwo_ponadpodstawowe's "_udzial" is the
//     case that suffix was written for -- there k and m are shares of two
//     DIFFERENT wholes (boys in technika as a share of all boys, girls as a
//     share of all girls), so k+m is not 100 and k/(k+m) means nothing.
//   - Kobiety/Mężczyźni are then redundant with them: k/(k+m)*100 reduces to
//     k exactly, so "Kobiety" and "% kobiet" paint the identical map. Only
//     the latter's label says the number is a percentage (the legend prints
//     bare numbers for every view), so offer that one and drop the pair that
//     reads as an unlabelled count.
// Różnica/Proporcje stay available -- k-m and k/m are genuinely different
// numbers from k, unlike the two sequential views.
function isComplementaryShareMeasure(meta, measure) {
  return meta.measures.find((o) => o.key === measure)?.complementaryShares === true;
}

// A measure describing the mapped unit itself rather than either sex (krs's
// "Spółki bez kobiet": what share of a powiat's companies have no women
// among their owners -- a fact about companies, not a number women have).
// k and m are null in the data, so every sex view would render "brak
// danych" everywhere; saying "not applicable" with a disabled button is the
// honest version of that, and leaves Ogółem as the only view. Distinct from
// sexScope: "women", where Kobiety IS the meaningful view.
function isTotalOnlyMeasure(meta, measure) {
  return meta.measures.find((o) => o.key === measure)?.totalOnly === true;
}

function canShowShares(meta, measure) {
  if (isTotalOnlyMeasure(meta, measure)) return false;
  if (isComplementaryShareMeasure(meta, measure)) return true;
  return meta.sharesMeaningful === true && !isRateMeasure(measure);
}

// shareWomen/shareMen replicate the same gate the map's own view buttons use
// (canShowShares) -- disabled there for a measure that isn't a raw headcount,
// so blank them in CSV exports too rather than exporting a k/(k+m) share
// that isn't a meaningful operation for that measure. Deliberately NOT the
// fuller applicableViewKeys() gate below (which also hides total/women/men/
// diff/ratio for sex-less or women-only variables) -- those already come out
// blank via VIEWS[key].pick()'s own null propagation when k/m are null, so
// the extra gating there only matters for deciding which table COLUMN to
// render at all, not what a CSV cell contains. Shared by downloadCsv() and
// the unit-overview panel's own CSV export.
function viewAppliesForCsv(viewKey, meta, measureKey) {
  if (viewKey !== "shareWomen" && viewKey !== "shareMen") return true;
  return canShowShares(meta, measureKey);
}

// Blank string for null/undefined/non-finite, otherwise the raw number --
// shared by every CSV row builder so a cell with no real value renders as
// empty rather than the literal string "null"/"undefined"/"NaN".
function numOrBlank(v) {
  return v === null || v === undefined || !Number.isFinite(v) ? "" : v;
}

// Every VIEWS key actually meaningful for one (variable, ageGroup, measure)
// combo -- extracted from populateCorrViewOptions (which built this same
// filtered key list inline) so the unit-overview panel's tables can use the
// identical gate to decide which widok COLUMNS to render at all, not just
// which cells to blank. See that function for what each branch mirrors on
// the map's own view buttons.
function applicableViewKeys(variable, meta, ageGroup, measure) {
  const totalOk = hasTotalFor(meta, ageGroup, measure);
  const sharesOk = canShowShares(meta, measure);
  const womenOnly = sexScopeFor(meta, ageGroup) === "women";
  const sexOk = hasSexData(variable);
  const binaryOk = !isBinaryMeasure(meta, measure);
  // Superseded by shareWomen/shareMen, which show the same numbers with a
  // label that says they are percentages -- see isComplementaryShareMeasure.
  const valueIsShare = isComplementaryShareMeasure(meta, measure);
  // Nothing but Ogółem can say anything about such a measure.
  if (isTotalOnlyMeasure(meta, measure)) return totalOk ? ["total"] : [];
  return Object.keys(VIEWS).filter((key) => {
    if (key === "total") return totalOk && !womenOnly;
    // A one-sex slice makes these constant (100% / 0%) rather than
    // informative, so they go off with the rest of the comparisons.
    if (key === "shareWomen" || key === "shareMen") return sharesOk && !womenOnly;
    if (key === "women") return sexOk && !valueIsShare;
    if (key === "men") return sexOk && !womenOnly && !valueIsShare;
    if (key === "diff") return sexOk && !womenOnly;
    if (key === "ratio" || key === "ratioInverse") return sexOk && !womenOnly && binaryOk;
    return true;
  });
}

function hasTotalForCurrentSelection() {
  return hasTotalFor(VARIABLE_META[state.variable], state.ageGroup, state.measure);
}

// Lets a measure override the variable-level unit (e.g. "głosów" for a votes
// measure sitting next to "osób" candidate/elected measures in the same
// variable) -- same lookup pattern as hasTotalFor above.
function unitFor(meta, measure) {
  const measureOpt = meta.measures.find((o) => o.key === measure);
  return measureOpt?.unit ?? meta.unit;
}

// True for a measure metadata-flagged `binary: true` (e.g. wybory_wojtowie's
// "elected" -- exactly one winner per gmina/year). VIEWS.ratio/ratioInverse
// divide k/m or m/k directly with no zero guard (bothOrNull only checks for
// null, not zero), so whenever the LOSING side is 0 -- the normal outcome for
// a single-winner count, not an edge case -- the result is JS Infinity,
// which valueFor()'s Number.isFinite check then renders as "brak danych".
// Confirmed live: 2024 alone shows 2085/2479 gminy as missing under
// Proporcja (M/K), all with complete real data, just because the winner was
// male. Gating the two ratio views off for binary measures (this function,
// used by applicableViewKeys/updateViewAvailability) steers users to Różnica
// or %kobiet/%mężczyzn instead, which both handle a zero side correctly.
function isBinaryMeasure(meta, measure) {
  return meta.measures.find((o) => o.key === measure)?.binary === true;
}

// "This only conceptually exists for one sex", resolved for the CURRENT
// ageGroup rather than the variable as a whole. Two shapes feed in:
//   meta.sexScope            -- the whole variable (mammografia, cytologia)
//   ageGroup.sexScope        -- one option within an otherwise two-sex
//                               variable (absencje's "Ciąża, poród i okres
//                               połogu": men have no rows in that ICD
//                               chapter at all, so Ogółem/Mężczyźni/Różnica/
//                               Proporcje/% are all meaningless there while
//                               staying perfectly meaningful for the same
//                               variable's other 21 chapters).
// An ageGroup-level scope is a narrowing only -- it can't widen a variable
// already scoped to one sex, so the variable-level flag wins when both are
// set. Same lookup pattern as hasTotalFor/unitFor above.
function sexScopeFor(meta, ageGroup) {
  return meta.sexScope ?? meta.ageGroups.find((o) => o.key === ageGroup)?.sexScope ?? null;
}

// Cached per variable (scanning every row is only worth doing once, same
// idea as nameCounts below) -- true if ANY row has a non-null m or k.
// Variables like gestosc_zaludnienia/dochody_* are never sex-disaggregated
// in the source at all (GUS just doesn't publish that split), so every row
// has m=k=null by design, not by gap -- Kobiety/Mężczyźni need to be
// disabled for those the same way Ogółem/% already are for their own
// not-applicable cases, or clicking them renders an all-"missing data" map.
let sexDataAvailability = {};

function hasSexData(variable) {
  if (variable in sexDataAvailability) return sexDataAvailability[variable];
  const data = loadedData[variable] || {};
  let found = false;
  outer: for (const teryt in data) {
    for (const year in data[teryt]) {
      for (const slice in data[teryt][year]) {
        const v = data[teryt][year][slice];
        if (v.m !== null || v.k !== null) {
          found = true;
          break outer;
        }
      }
    }
  }
  sexDataAvailability[variable] = found;
  return found;
}

// Whether a (variable, ageGroup, measure) slice's raw t/m/k are ALWAYS
// whole numbers across every teryt/year it has -- true for a genuine
// headcount/vote/incident count (BDL/PKW/CKE only ever publish those as
// integers), false for anything continuous (average scores, wages, rates,
// density...). Drives whether Kobiety/Mężczyźni/Ogółem/Różnica should show
// a decimal at all (see effectiveDecimals) -- data-driven rather than
// guessed from the unit string, so it doesn't need a hand-maintained list
// of which units are "count-like" and can't silently miss one. Cached per
// slice the same way hasSexData caches per variable, for the same reason
// (scanning every row is only worth doing once).
let integerSliceCache = {};
function isIntegerValuedSlice(variable, ageGroup, measure) {
  const key = `${variable}__${ageGroup}__${measure}`;
  if (key in integerSliceCache) return integerSliceCache[key];
  const slice = sliceKey(ageGroup, measure);
  const data = loadedData[variable] || {};
  let allInteger = true;
  outer: for (const teryt in data) {
    for (const year in data[teryt]) {
      const d = data[teryt][year][slice];
      if (!d) continue;
      for (const v of [d.t, d.m, d.k]) {
        if (v !== null && !Number.isInteger(v)) {
          allInteger = false;
          break outer;
        }
      }
    }
  }
  integerSliceCache[key] = allInteger;
  return allInteger;
}

// Kobiety/Mężczyźni/Ogółem/Różnica read the raw stored value directly (or a
// plain difference of two such values) -- their precision should match the
// SOURCE data's own. Proporcja (K/M, M/K) and % kobiet/% mężczyzn always
// involve a division, which stays genuinely fractional even when k/m/t
// themselves are always whole numbers (e.g. 15/10 = 1,5), so those keep
// their own fixed decimals unconditionally.
function isDirectCountView(view) {
  return view === VIEWS.women || view === VIEWS.men || view === VIEWS.total || view === VIEWS.diff;
}

function effectiveDecimals(view, isIntegerData) {
  return isIntegerData && isDirectCountView(view) ? 0 : view.decimals;
}

function updateViewAvailability() {
  const totalBtn = document.querySelector('#view-buttons button[data-view-key="total"]');
  if (!totalBtn) return;
  const meta = VARIABLE_META[state.variable];
  // Not "the other sex's data happens to be missing" (that's hasSexData
  // below) -- this only conceptually exists for women (a screening
  // programme; or, per-ageGroup, an ICD chapter like pregnancy/childbirth),
  // so Ogółem/Mężczyźni/diverging views are wrong to even offer, not just
  // currently empty. Resolved per ageGroup -- see sexScopeFor().
  const womenOnly = sexScopeFor(meta, state.ageGroup) === "women";

  const totalOk = hasTotalForCurrentSelection() && !womenOnly;
  totalBtn.disabled = !totalOk;
  totalBtn.title = totalOk
    ? ""
    : womenOnly
    ? t("gate_women_only")
    : t("gate_total_unavailable");

  // Kobiety/Mężczyźni obviously need m/k, but so do the diverging views --
  // Różnica is k-m, both Proporcje are k/m or m/k -- so all five are gated
  // on the same hasSexData() check, not just the two sequential ones. A
  // womenOnly variable is the one exception: Kobiety itself stays gated on
  // real data (sexOk), but the other four are forced off regardless.
  const sexOk = hasSexData(state.variable);
  // Proporcja (K/M)/(M/K) additionally need a non-binary measure -- see
  // isBinaryMeasure()'s comment: dividing straight through a zero side
  // (the NORMAL outcome for a single-winner count like wybory_wojtowie's
  // "elected") produces Infinity, which valueFor() then renders as missing
  // for the overwhelming majority of units. Różnica/%kobiet/%mężczyzn all
  // handle a zero side correctly, so only the two ratio views are gated.
  const binaryOk = !isBinaryMeasure(VARIABLE_META[state.variable], state.measure);
  // Kobiety/Mężczyźni only -- these two are exactly what %kobiet/%mężczyzn
  // already show for such a measure, minus the "%" in the label. See
  // isComplementaryShareMeasure; Różnica/Proporcje below stay untouched.
  const valueIsShare = isComplementaryShareMeasure(meta, state.measure);
  // Not about either sex at all -- every one of these five goes off, and so
  // do the two share views below. See isTotalOnlyMeasure.
  const totalOnly = isTotalOnlyMeasure(meta, state.measure);
  for (const key of ["women", "men", "diff", "ratio", "ratioInverse"]) {
    const btn = document.querySelector(`#view-buttons button[data-view-key="${key}"]`);
    if (!btn) continue;
    const isRatio = key === "ratio" || key === "ratioInverse";
    const isSequential = key === "women" || key === "men";
    const enabled =
      (key === "women" ? sexOk : sexOk && !womenOnly && (!isRatio || binaryOk)) &&
      !(isSequential && valueIsShare) &&
      !totalOnly;
    btn.disabled = !enabled;
    btn.title = enabled
      ? ""
      : totalOnly
      ? t("gate_total_only")
      : isSequential && valueIsShare
      ? t("gate_value_is_share")
      : womenOnly
      ? t("gate_women_only")
      : isRatio && sexOk && !binaryOk
      ? t("gate_single_winner")
      : t("gate_no_sex_breakdown");
  }

  // % kobiet / % mężczyzn compute k/(k+m) -- only meaningful when k and m
  // are COUNTS (people, pupils, votes), not rates or scores. Adding two
  // unemployment rates and dividing tells you nothing, so these views stay
  // disabled unless the variable opts in with sharesMeaningful: true --
  // and even then, disabled again for this variable's own "_per100k"
  // measures specifically, which are themselves already a rate.
  // ...and off entirely for a one-sex slice, where they'd be a constant
  // 100%/0% rather than a share worth mapping.
  const sharesOk = canShowShares(meta, state.measure) && !womenOnly;
  for (const key of ["shareWomen", "shareMen"]) {
    const btn = document.querySelector(`#view-buttons button[data-view-key="${key}"]`);
    if (!btn) continue;
    btn.disabled = !sharesOk;
    btn.title = sharesOk
      ? ""
      : totalOnly
      ? t("gate_total_only")
      : womenOnly
      ? t("gate_women_only")
      : t("gate_shares_not_applicable");
  }

  // Read back off the DOM rather than re-deriving which of the three
  // disabled-conditions above applies -- one source of truth for "is the
  // currently selected view actually clickable", so a future fourth
  // disabling condition can't be added above without this fallback noticing.
  const currentBtn = document.querySelector(`#view-buttons button[data-view-key="${state.view}"]`);
  if (currentBtn && currentBtn.disabled) {
    // "women" used to be a safe last resort (it was only ever disabled
    // together with every other sex view, where nothing else would do
    // either), but a complementaryShares measure disables it while leaving
    // five views live -- so fall through to the variable's own preferred
    // view, then to whatever is actually clickable, rather than parking
    // state.view on a disabled button.
    const enabled = (key) => {
      const b = document.querySelector(`#view-buttons button[data-view-key="${key}"]`);
      return !!b && !b.disabled;
    };
    const preferred = defaultView(state.variable);
    const firstEnabled = [...document.querySelectorAll("#view-buttons button")].find((b) => !b.disabled);
    state.view = totalOk
      ? "total"
      : enabled(preferred)
      ? preferred
      : firstEnabled
      ? firstEnabled.dataset.viewKey
      : "women";
    [...document.querySelectorAll("#view-buttons button")].forEach((b) =>
      b.classList.toggle("active", b.dataset.viewKey === state.view)
    );
  }
}

function buildYearSlider() {
  const slider = document.getElementById("year-slider");
  const label = document.getElementById("year-value");
  syncYearSlider();
  // Dragging fires 'input' far faster than updateAll() can keep up with at
  // gmina scale (2479 polygons restyled + rankings re-sorted per call) --
  // without this, a drag queues up dozens of full re-renders that keep
  // running long after the pointer has already moved on, reading as a
  // freeze. Coalescing to one updateAll() per animation frame keeps the
  // thumb/label snappy (those stay untouched, they're cheap) while capping
  // the expensive part to what the screen can actually show anyway.
  let updatePending = false;
  slider.addEventListener("input", () => {
    const years = availableYears(state.variable, state.ageGroup, state.measure).map(Number);
    const raw = Number(slider.value);
    const nearest = years.reduce((a, b) => (Math.abs(b - raw) < Math.abs(a - raw) ? b : a));
    state.year = nearest;
    slider.value = nearest; // snap the visible thumb, not just the stored state
    label.textContent = state.year;
    if (!updatePending) {
      updatePending = true;
      requestAnimationFrame(() => {
        updatePending = false;
        updateAll();
      });
    }
  });
  // Left/Right (and Up/Down, the same pair a native range input already
  // treats as equivalent) used to be handled by the browser's own default
  // arrow-key step, which is 1 regardless of min/max -- fine for a
  // variable with data every year, but for one with real gaps (e.g.
  // election years 4-6 apart) a single arrow press moved the raw value by
  // only 1, and the 'input' handler above then snapped it to the NEAREST
  // available year, which was almost always the year you were ALREADY on
  // (still closer than the next real one) -- the slider looked stuck,
  // silently eating every arrow press. Handled explicitly here instead:
  // jump straight to the adjacent entry in the actual sorted year list,
  // keeping min/max (and so the track's real proportional scale, e.g. a
  // visible gap between 1998 and 2002) completely unchanged -- only
  // keyboard stepping is special-cased, dragging still uses the 'input'
  // handler above untouched.
  slider.addEventListener("keydown", (e) => {
    if (!["ArrowRight", "ArrowUp", "ArrowLeft", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const years = availableYears(state.variable, state.ageGroup, state.measure).map(Number).sort((a, b) => a - b);
    const idx = years.indexOf(state.year);
    const forward = e.key === "ArrowRight" || e.key === "ArrowUp";
    const nextIdx = Math.min(years.length - 1, Math.max(0, idx + (forward ? 1 : -1)));
    state.year = years[nextIdx];
    slider.value = state.year;
    label.textContent = state.year;
    updateAll();
  });
}

function normalizePl(s) {
  return s
    .toLowerCase()
    .replace(/ł/g, "l")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

// A handful of powiat names are legitimately reused across voivodeships (e.g.
// "powiat opolski" exists in both woj. lubelskie and woj. opolskie -- real
// Polish administrative geography, not a data bug). Disambiguate by
// appending the voivodeship whenever a name isn't unique.
const VOIVODESHIP_BY_CODE = {
  "02": "dolnośląskie", "04": "kujawsko-pomorskie", "06": "lubelskie", "08": "lubuskie",
  "10": "łódzkie", "12": "małopolskie", "14": "mazowieckie", "16": "opolskie",
  "18": "podkarpackie", "20": "podlaskie", "22": "pomorskie", "24": "śląskie",
  "26": "świętokrzyskie", "28": "warmińsko-mazurskie", "30": "wielkopolskie", "32": "zachodniopomorskie",
};
function displayName(teryt, name) {
  if ((nameCounts[name] || 0) <= 1) return name;
  return `${name} (${VOIVODESHIP_BY_CODE[teryt.slice(0, 2)] || teryt.slice(0, 2)})`;
}

// Shared by the mouseover handler and the search-result jump -- both need
// the tooltip's HTML set immediately before it can actually be shown.
function setTooltipContent(layer, teryt, name) {
  const value = mapValueFor(teryt);
  layer.setTooltipContent(
    `<strong>${displayName(teryt, name)}</strong><br>${VIEWS[state.view].label}, ${state.year}: <span class="val">${formatValue(value)}</span>`
  );
}

function buildSearch() {
  const input = document.getElementById("search-input");
  const list = document.getElementById("search-results");
  input.addEventListener("input", () => {
    const q = normalizePl(input.value.trim());
    list.innerHTML = "";
    if (q.length < 2) return;
    const matches = Object.entries(terytToName)
      .filter(([teryt, name]) => normalizePl(name).includes(q) || teryt.includes(q))
      .slice(0, 8);
    matches.forEach(([teryt, name]) => {
      const item = document.createElement("li");
      item.textContent = displayName(teryt, name);
      item.addEventListener("click", () => {
        const layer = terytToLayer[teryt];
        map.fitBounds(layer.getBounds(), { maxZoom: 9 });
        highlight(layer);
        setTooltipContent(layer, teryt, name); // bypasses mouseover, so needs it set explicitly
        layer.openTooltip();
        tapHighlightedLayer = layer; // so a later tap on a different region (see bindFeatureLayer) knows to undo this one too
        input.value = "";
        list.innerHTML = "";
      });
      list.appendChild(item);
    });
  });
}

// Builds (once, lazily) the {teryt, level, name} index the "Sprawdź gminę /
// ..." panel searches across all four levels with -- unlike the main search
// above, which only ever searches whichever ONE level's terytToName is
// currently on screen. loadBoundaries() itself already caches per level, so
// this just reshapes whatever's loaded (fetching the other levels for the
// first time here if the user hasn't switched to them on the map yet).
async function ensureUnitOverviewIndex() {
  if (!unitOverviewIndexPromise) unitOverviewIndexPromise = buildUnitOverviewIndex();
  return unitOverviewIndexPromise;
}

async function buildUnitOverviewIndex() {
  const levels = Object.keys(BOUNDARY_FILES);
  const boundaries = await Promise.all(levels.map(loadBoundaries));
  const index = [];
  unitOverviewNameCounts = {};
  levels.forEach((level, i) => {
    const counts = {};
    for (const feature of boundaries[i].features) {
      const teryt = feature.properties.JPT_KOD_JE;
      const name = feature.properties.JPT_NAZWA_;
      index.push({ teryt, level, name });
      counts[name] = (counts[name] || 0) + 1;
    }
    unitOverviewNameCounts[level] = counts;
  });
  return index;
}

// Always shows the level (unlike the map's own displayName, which only adds
// a qualifier for same-level name collisions) -- a bare "Bielany" is
// ambiguous here in a way it isn't on the map, since this search spans all
// four levels and the same name can legitimately exist at more than one.
function unitOverviewDisplayName(entry) {
  const levelLabel = LEVEL_LABELS[entry.level];
  const count = unitOverviewNameCounts[entry.level][entry.name] || 0;
  if (count <= 1) return `${entry.name} (${levelLabel})`;
  const voivodeship = VOIVODESHIP_BY_CODE[entry.teryt.slice(0, 2)] || entry.teryt.slice(0, 2);
  return `${entry.name} (${levelLabel}, ${voivodeship})`;
}

function buildUnitOverviewSearch() {
  const input = document.getElementById("unit-overview-search-input");
  const list = document.getElementById("unit-overview-search-results");
  // Pre-warms the index on focus (before the user finishes typing) since it
  // can mean fetching boundary files tens of MB in size -- doesn't await it,
  // the input handler below awaits the same cached promise regardless.
  input.addEventListener("focus", () => ensureUnitOverviewIndex(), { once: true });
  input.addEventListener("input", async () => {
    const q = normalizePl(input.value.trim());
    list.innerHTML = "";
    if (q.length < 2) return;
    const index = await ensureUnitOverviewIndex();
    const matches = index.filter((e) => normalizePl(e.name).includes(q) || e.teryt.includes(q)).slice(0, 8);
    matches.forEach((entry) => {
      const item = document.createElement("li");
      item.textContent = unitOverviewDisplayName(entry);
      item.addEventListener("click", () => {
        selectUnitOverview(entry.teryt, entry.level, entry.name);
        input.value = "";
        list.innerHTML = "";
      });
      list.appendChild(item);
    });
  });
}

// Only topics with at least one variable actually available at `level` --
// e.g. election variables (gmina/powiat/wojewodztwo) don't offer "Zdrowie"
// at all if every health variable there is powiat-only and level is gmina.
function topicsForLevel(level) {
  return topicsInUse().filter((topic) => variablesForLevelInTopic(level, topic).length > 0);
}

function variablesForLevelInTopic(level, topic) {
  return variablesInTopic(topic).filter((k) => VARIABLE_META[k].levels.some((l) => l.key === level));
}

// Closest entry in `years` (ascending) to `target`; exact ties favor the
// more recent year (iterating ascending and replacing on <= keeps moving
// forward through equal-distance candidates). Used by the "Stan obecny" tab
// to still show *something* for a variable whose own year granularity
// (e.g. election years only) doesn't include the map's currently selected
// year.
function nearestAvailableYear(years, target) {
  return years.reduce((best, y) => (Math.abs(y - target) <= Math.abs(best - target) ? y : best));
}

async function selectUnitOverview(teryt, level, name) {
  unitOverviewState = { teryt, level, name, tab: unitOverviewState?.tab ?? "current", topicData: new Map() };
  document.getElementById("unit-overview-content").hidden = false;
  document.getElementById("unit-overview-title").textContent = `${name} (${LEVEL_LABELS[level]})`;
  setUnitOverviewTab(unitOverviewState.tab);
  renderUnitOverviewTopics();
}

function setUnitOverviewTab(tab) {
  unitOverviewState.tab = tab;
  document.getElementById("unit-overview-tab-current").classList.toggle("active", tab === "current");
  document.getElementById("unit-overview-tab-trend").classList.toggle("active", tab === "trend");
  document.getElementById("unit-overview-pane-current").hidden = tab !== "current";
  document.getElementById("unit-overview-pane-trend").hidden = tab !== "trend";
}

// Rebuilds the topic <details> skeletons (collapsed) in both tabs for
// whichever unit was just selected -- cheap, just topic labels, no variable
// data fetched until a topic is actually opened (see ensureTopicLoaded).
function renderUnitOverviewTopics() {
  const { level } = unitOverviewState;
  const topics = topicsForLevel(level);
  const containerIds = { current: "unit-overview-pane-current", trend: "unit-overview-pane-trend-topics" };
  for (const paneKey of Object.keys(containerIds)) {
    const container = document.getElementById(containerIds[paneKey]);
    if (topics.length === 0) {
      container.innerHTML = `<p class="corr-note">${t("unit_overview_no_variables_level")}</p>`;
      continue;
    }
    container.innerHTML = topics
      .map(
        (topic) => `
      <details class="variable-details unit-overview-topic" data-topic="${topic}">
        <summary>${TOPICS[topic]}</summary>
        <div class="unit-overview-topic-body"></div>
      </details>`
      )
      .join("");
    container.querySelectorAll("details").forEach((el) => {
      el.addEventListener("toggle", async () => {
        if (!el.open) return;
        const rows = await ensureTopicLoaded(el.dataset.topic);
        renderTopicBody(paneKey, el, rows);
      });
      // Delegated (not per-select, since every render throws the selects
      // away and rebuilds them) -- a group's Miara choice is mutated
      // directly on its cached group object, so it survives being
      // re-rendered and is shared between both tabs (picking a month in
      // "Stan obecny" also changes what "Zmiana w czasie" shows for that
      // same variable, deliberately -- it's one selection, not a per-tab
      // one). ageGroup has no selector to delegate for -- see below, every
      // ageGroup option now gets its own row automatically instead.
      el.addEventListener("change", (e) => {
        const select = e.target;
        if (!select.matches("select[data-group-key]")) return;
        const groups = unitOverviewState.topicData.get(el.dataset.topic);
        const group = groups.find((g) => g.key === select.dataset.groupKey);
        group.measureKey = select.value;
        refreshOpenUnitOverviewTopics("current");
        refreshOpenUnitOverviewTopics("trend");
      });
    });
  }
}

// Lazy-loads (and caches on unitOverviewState.topicData) every variable in
// `topic` available at the selected unit's level, keeping only the ones
// present at all for this exact teryt -- most of a topic's variables
// commonly won't be (e.g. checking a podregion against a topic full of
// powiat/gmina-only variables). One entry per VARIABLE (not per ageGroup --
// every ageGroup this variable has gets its own table row automatically, see
// expandGroupRows), starting on its FIRST measure option (Miara stays a
// pick-one control, unlike ageGroup -- see renderMeasureSelector). Keeps
// the FULL per-year data (every ageGroup x measure), not just one slice, so
// switching Miara or scanning every ageGroup doesn't need a re-fetch.
async function ensureTopicLoaded(topic) {
  const { teryt, level, topicData } = unitOverviewState;
  if (topicData.has(topic)) return topicData.get(topic);
  const variableKeys = variablesForLevelInTopic(level, topic);
  await Promise.all(variableKeys.map(loadVariable));
  const groups = [];
  for (const key of variableKeys) {
    const meta = VARIABLE_META[key];
    const rawData = (loadedData[key] || {})[teryt];
    if (!rawData) continue; // this unit has no data at all for this variable, under ANY combo
    groups.push({ key, meta, measureKey: meta.measures[0].key, rawData });
  }
  topicData.set(topic, groups);
  return groups;
}

// One sub-row per ageGroup option of `group` (all of them, shown regardless
// of whether this exact unit has data there -- a section/category with
// nothing shows "brak danych" rather than silently vanishing, keeping the
// row set predictable rather than shifting with data availability),
// combined with that group's single shared Miara selection.
function expandGroupRows(group) {
  return group.meta.ageGroups.map((ageGroupOpt) => {
    const slice = sliceKey(ageGroupOpt.key, group.measureKey);
    const years = Object.keys(group.rawData)
      .filter((y) => group.rawData[y][slice])
      .map(Number)
      .sort((a, b) => a - b);
    const dataByYear = new Map(years.map((y) => [y, group.rawData[String(y)][slice]]));
    const viewKeys = applicableViewKeys(group.key, group.meta, ageGroupOpt.key, group.measureKey);
    return { ageGroupOpt, years, dataByYear, viewKeys };
  });
}

// The variable-name cell, spanning every one of its ageGroup sub-rows
// (rowspan) so it reads as one grouped "index" entry rather than repeating
// per section/category -- only rendered once per group, by the caller, on
// that group's FIRST sub-row. Miara lives here (not per sub-row) since it's
// one shared choice across the whole group, same reasoning as the rowspan
// itself.
function renderGroupNameCell(group, rowCount) {
  const measureSelect =
    group.meta.measures.length > 1
      ? `<div class="unit-overview-dim-selects"><label class="unit-overview-dim-select">${t("label_measure")} <select data-group-key="${group.key}" data-dim="measure">${group.meta.measures
          .map((o) => `<option value="${o.key}" ${o.key === group.measureKey ? "selected" : ""}>${escapeXml(o.label)}</option>`)
          .join("")}</select></label></div>`
      : "";
  // class, not relying on nth-child -- a sub-row that omits this cell (every
  // one after the group's first, since this one has rowspan) shifts every
  // OTHER cell's nth-child index in that <tr> back by one, so a position-
  // based CSS selector would silently target the wrong column there.
  return `<td class="unit-overview-name-col" rowspan="${rowCount}" title="${escapeXml(group.meta.meaning)}">
    <div class="unit-overview-var-label">${escapeXml(group.meta.label)}</div>
    ${measureSelect}
  </td>`;
}

function renderTopicBody(paneKey, detailsEl, groups) {
  const body = detailsEl.querySelector(".unit-overview-topic-body");
  if (paneKey === "current") {
    body.innerHTML = renderCurrentTable(groups);
  } else {
    const widokKey = document.getElementById("unit-overview-widok-select").value;
    body.innerHTML = renderTrendTable(groups, widokKey);
    // Years run oldest -> newest left to right (see renderTrendTable), so
    // the newest data is what should be in view without scrolling -- the
    // pinned name/ageGroup columns stay put regardless (see their sticky
    // CSS), only the year columns actually scroll.
    const wrap = body.querySelector(".unit-overview-table-wrap");
    if (wrap) wrap.scrollLeft = wrap.scrollWidth;
  }
}

// Re-renders whichever topics are already expanded, from cached data (no
// re-fetch) -- called when state.year changes (map's own year slider, so
// "Stan obecny" always reflects it, per the "inherit the map's year" choice)
// and when the trend tab's widok selector changes.
function refreshOpenUnitOverviewTopics(paneKey) {
  if (!unitOverviewState) return;
  const containerId = paneKey === "current" ? "unit-overview-pane-current" : "unit-overview-pane-trend-topics";
  document.getElementById(containerId).querySelectorAll("details[open]").forEach((el) => {
    const groups = unitOverviewState.topicData.get(el.dataset.topic);
    if (groups) renderTopicBody(paneKey, el, groups);
  });
}

function renderCurrentTable(groups) {
  if (groups.length === 0) return `<p class="corr-note">${t("unit_overview_no_data_topic")}</p>`;
  const cols = Object.keys(VIEWS);
  const header = `<tr><th class="unit-overview-name-col">${t("label_variable")}</th><th class="unit-overview-agegroup-col">${t("corr_agegroup_label")}</th>${cols.map((k) => `<th>${VIEWS[k].label}</th>`).join("")}</tr>`;
  const body = groups
    .map((group) => {
      const subRows = expandGroupRows(group);
      return subRows
        .map((sub, i) => {
          const nameCell = i === 0 ? renderGroupNameCell(group, subRows.length) : "";
          if (sub.years.length === 0) {
            // The variable is real here, just not for this ageGroup (e.g.
            // this PKD section has nothing) -- distinct from "—", which
            // means a widok doesn't apply to the variable at all.
            return `<tr>${nameCell}<td class="unit-overview-agegroup-col">${escapeXml(sub.ageGroupOpt.label)}</td>${cols.map(() => `<td>${t("no_data")}</td>`).join("")}</tr>`;
          }
          const year = nearestAvailableYear(sub.years, state.year);
          const d = sub.dataByYear.get(year);
          const yearNote = year !== state.year ? ` <span class="unit-overview-year-note">(${year})</span>` : "";
          const isIntegerData = isIntegerValuedSlice(group.key, sub.ageGroupOpt.key, group.measureKey);
          const cells = cols
            .map((k) => {
              if (!sub.viewKeys.includes(k)) return "<td>—</td>";
              const view = VIEWS[k];
              const unit = view.unit !== undefined ? view.unit : unitFor(group.meta, group.measureKey);
              return `<td>${formatValueWithView(view.pick(d), view, unit, isIntegerData)}</td>`;
            })
            .join("");
          return `<tr>${nameCell}<td class="unit-overview-agegroup-col">${escapeXml(sub.ageGroupOpt.label)}${yearNote}</td>${cells}</tr>`;
        })
        .join("");
    })
    .join("");
  return `<div class="unit-overview-table-wrap"><table class="unit-overview-table">${header}${body}</table></div>`;
}

function renderTrendTable(groups, widokKey) {
  if (groups.length === 0) return `<p class="corr-note">${t("unit_overview_no_data_topic")}</p>`;
  const view = VIEWS[widokKey];
  const expandedGroups = groups.map((group) => ({ group, subRows: expandGroupRows(group) }));
  const years = [...new Set(expandedGroups.flatMap(({ subRows }) => subRows.flatMap((sub) => sub.years)))].sort((a, b) => a - b);
  if (years.length === 0) return `<p class="corr-note">${t("unit_overview_no_data_topic")}</p>`;
  const header = `<tr><th class="unit-overview-name-col">${t("label_variable")}</th><th class="unit-overview-agegroup-col">${t("corr_agegroup_label")}</th>${years.map((y) => `<th>${y}</th>`).join("")}</tr>`;
  const body = expandedGroups
    .map(({ group, subRows }) => {
      const unit = view.unit !== undefined ? view.unit : unitFor(group.meta, group.measureKey);
      return subRows
        .map((sub, i) => {
          const nameCell = i === 0 ? renderGroupNameCell(group, subRows.length) : "";
          const applicable = sub.viewKeys.includes(widokKey);
          const isIntegerData = isIntegerValuedSlice(group.key, sub.ageGroupOpt.key, group.measureKey);
          const cells = years
            .map((y) => {
              if (!applicable || !sub.dataByYear.has(y)) return "<td>—</td>";
              return `<td>${formatValueWithView(view.pick(sub.dataByYear.get(y)), view, unit, isIntegerData)}</td>`;
            })
            .join("");
          return `<tr>${nameCell}<td class="unit-overview-agegroup-col">${escapeXml(sub.ageGroupOpt.label)}</td>${cells}</tr>`;
        })
        .join("");
    })
    .join("");
  return `<div class="unit-overview-table-wrap"><table class="unit-overview-table">${header}${body}</table></div>`;
}

function slugifyForFilename(s) {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

// Full data dump for the selected unit: every variable applicable to its
// level (not just the topics currently expanded on screen -- expand/collapse
// there is a display convenience, not a data filter), every ageGroup x
// measure x year combination it has (unlike the on-screen tables, which use
// only each variable's first ageGroup/measure option for readability), all 8
// widoki. Same row shape and ";"-delimited/","-decimal formatting as the
// main "Pobierz dane" panel's downloadCsv(), via the same triggerCsvDownload.
async function downloadUnitOverviewCsv() {
  if (!unitOverviewState) return;
  const { teryt, level, name } = unitOverviewState;
  const btn = document.getElementById("unit-overview-csv-btn");
  const originalLabel = btn.textContent;
  btn.disabled = true;
  btn.textContent = t("loading_data");
  try {
    const variableKeys = Object.keys(VARIABLE_META).filter((k) => VARIABLE_META[k].levels.some((l) => l.key === level));
    await Promise.all(variableKeys.map(loadVariable));

    const levelLabel = LEVEL_LABELS[level];
    const header = [...t("csv_header")];
    for (const viewKey of Object.keys(VIEWS)) header.push(VIEWS[viewKey].csvSlug);
    const rows = [header];

    for (const key of variableKeys) {
      const meta = VARIABLE_META[key];
      const data = (loadedData[key] || {})[teryt];
      if (!data) continue;
      for (const ageGroupOpt of meta.ageGroups) {
        for (const measureOpt of meta.measures) {
          const slice = sliceKey(ageGroupOpt.key, measureOpt.key);
          for (const year in data) {
            const d = data[year][slice];
            if (!d) continue;
            const row = [meta.label, levelLabel, ageGroupOpt.label, measureOpt.label, teryt, name, year, numOrBlank(d.k), numOrBlank(d.m), numOrBlank(d.t)];
            for (const viewKey of Object.keys(VIEWS)) {
              const v = viewAppliesForCsv(viewKey, meta, measureOpt.key) ? VIEWS[viewKey].pick(d) : null;
              row.push(numOrBlank(v));
            }
            rows.push(row);
          }
        }
      }
    }
    triggerCsvDownload(rows, `${t("csv_filename_unit_prefix")}${slugifyForFilename(name)}.csv`);
  } finally {
    btn.disabled = false;
    btn.textContent = originalLabel;
  }
}

function buildUnitOverviewPanel() {
  buildUnitOverviewSearch();
  document.getElementById("unit-overview-tab-current").addEventListener("click", () => {
    if (unitOverviewState) setUnitOverviewTab("current");
  });
  document.getElementById("unit-overview-tab-trend").addEventListener("click", () => {
    if (unitOverviewState) setUnitOverviewTab("trend");
  });
  const widokSelect = document.getElementById("unit-overview-widok-select");
  widokSelect.innerHTML = Object.entries(VIEWS)
    .map(([k, v]) => `<option value="${k}">${v.label}</option>`)
    .join("");
  widokSelect.value = "total";
  widokSelect.addEventListener("change", () => refreshOpenUnitOverviewTopics("trend"));
  document.getElementById("unit-overview-csv-btn").addEventListener("click", downloadUnitOverviewCsv);
}

function updateRankings(domain) {
  const rows = [];
  const data = loadedData[state.variable] || {};
  for (const teryt in data) {
    if (!(teryt in terytToName)) continue; // no map polygon (e.g. pre-2002 Warszawa dzielnice) -- rankings only list units actually on the map
    const v = mapValueFor(teryt);
    if (v !== null) rows.push({ teryt, name: displayName(teryt, terytToName[teryt]), value: v });
  }
  rows.sort((a, b) => b.value - a.value);

  const top = rows.slice(0, 20);
  const bottom = rows.slice(-20).reverse();

  const render = (el, list) => {
    el.innerHTML = list
      .map((r) => `<li><span>${r.name}</span><span class="val">${formatValue(r.value)}</span></li>`)
      .join("");
  };
  render(document.getElementById("ranking-top"), top);
  render(document.getElementById("ranking-bottom"), bottom);
}

// --- Download panel ---

// "Zaznacz wszystko" master checkbox for one Pobierz-dane list -- clicking
// it checks/unchecks every checkbox currently rendered inside `containerId`
// (found live at click time, not a fixed snapshot, so it still works after
// the container's contents change). The master's own checked/indeterminate
// state stays in sync with whatever the individual checkboxes are doing,
// via a delegated `change` listener on the container itself -- that keeps
// working even after the container's innerHTML is replaced wholesale
// (rebuilding is how download-level/agegroup/measure refresh), since the
// listener lives on the container element, not the checkboxes.
//
// A programmatic innerHTML rebuild does NOT fire `change` events, though,
// so it can't resync the master by itself -- callers that replace a
// container's contents (updateDownloadDimensionOptions) must call the
// returned `sync` function afterward to catch up.
function wireSelectAll(masterId, containerId, onToggle) {
  const master = document.getElementById(masterId);
  const container = document.getElementById(containerId);
  const boxes = () => [...container.querySelectorAll('input[type="checkbox"]')];
  const sync = () => {
    const bs = boxes();
    const checkedCount = bs.filter((b) => b.checked).length;
    master.checked = bs.length > 0 && checkedCount === bs.length;
    master.indeterminate = checkedCount > 0 && checkedCount < bs.length;
  };
  master.addEventListener("change", () => {
    boxes().forEach((b) => (b.checked = master.checked));
    onToggle?.();
  });
  container.addEventListener("change", (e) => {
    if (e.target !== master) sync();
  });
  sync();
  return sync;
}

// sync functions for the three dimension lists' "Zaznacz wszystko" masters
// -- re-run at the end of updateDownloadDimensionOptions(), after it
// rebuilds their containers, so the masters reflect the fresh checkboxes'
// actual (preserved-where-possible) checked state rather than going stale.
let downloadDimSelectAllSyncs = [];

// Variable selection is two nested expandable lists (Temat -> Zmienna),
// mirroring the map's own Temat/Zmienna controls but independent of them --
// this is its own multi-select, not tied to whatever's on the map. The
// current map variable's topic starts open and its variable pre-checked;
// everything else starts collapsed and unchecked.
function buildDownloadPanel() {
  const container = document.getElementById("download-variables");
  const currentTopic = VARIABLE_META[state.variable].topic;
  container.innerHTML = topicsInUse()
    .map((topic) => {
      const keys = variablesInTopic(topic);
      const items = keys
        .map(
          (key) =>
            `<label class="download-var-item"><input type="checkbox" value="${key}" ${key === state.variable ? "checked" : ""}> ${VARIABLE_META[key].label}</label>`
        )
        .join("");
      return `<details class="download-dim" data-topic="${topic}"${topic === currentTopic ? " open" : ""}><summary>${TOPICS[topic]}</summary><div class="dim-options">${items}</div></details>`;
    })
    .join("");

  container.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
    cb.addEventListener("change", updateDownloadDimensionOptions);
  });

  // Wired once (buildDownloadPanel only ever runs once, at init) -- re-
  // wiring on every call would stack duplicate listeners on these static
  // master checkboxes, which live in index.html, not inside the rebuilt
  // container innerHTML.
  wireSelectAll("download-variables-select-all", "download-variables", updateDownloadDimensionOptions);
  downloadDimSelectAllSyncs = [
    wireSelectAll("download-level-select-all", "download-level"),
    wireSelectAll("download-agegroup-select-all", "download-agegroup"),
    wireSelectAll("download-measure-select-all", "download-measure"),
  ];

  // Widok isn't per-variable like Poziom/Grupa wieku/Miara (VIEWS is one
  // global object, not modeled per-variable in VARIABLE_META), so unlike
  // those three it's built once, statically, here -- no
  // updateDownloadDimensionOptions-style dynamic filtering needed. Checked
  // by default, matching the sibling lists' own "nothing checked yet ->
  // treat as all checked" convention.
  const viewContainer = document.getElementById("download-view");
  viewContainer.innerHTML = Object.keys(VIEWS)
    .map((key) => `<label class="dim-option"><input type="checkbox" value="${key}" checked> ${VIEWS[key].label}</label>`)
    .join("");
  wireSelectAll("download-view-select-all", "download-view");

  updateDownloadDimensionOptions();
}

// The Poziom/Grupa wieku/Miara lists only show options that at least one
// CHECKED variable actually has -- e.g. checking only "Radni powiatu" hides
// "Ósmoklasiści"/"Średnia"/"Mediana" entirely rather than leaving them
// visible but pointless. Falls back to the full union when nothing is
// checked yet (first build), and preserves whatever was already
// checked/unchecked for labels that remain available across a rebuild.
function updateDownloadDimensionOptions() {
  const checkedVars = [...document.querySelectorAll("#download-variables input:checked")].map((cb) => cb.value);
  const relevantVars = checkedVars.length ? checkedVars : Object.keys(VARIABLE_META);

  const unionLabelsFor = (dim) => {
    const labels = new Set();
    for (const key of relevantVars) {
      // "levels" specifically needs localizedLevels() -- variables.js's own
      // per-variable levels[].label is never mutated by a language switch
      // (see localizedLevels()'s own comment), unlike ageGroups/measures,
      // whose labels ARE updated in place by applyVariableMetaLanguage().
      const options = dim === "levels" ? localizedLevels(VARIABLE_META[key][dim]) : VARIABLE_META[key][dim];
      for (const o of options) labels.add(o.label);
    }
    return [...labels];
  };

  for (const [id, dim] of [["download-level", "levels"], ["download-agegroup", "ageGroups"], ["download-measure", "measures"]]) {
    const container = document.getElementById(id);
    const previouslyChecked = new Set(checkedLabels(id));
    const labels = unionLabelsFor(dim);
    container.innerHTML = labels
      .map((label) => {
        const isChecked = previouslyChecked.size === 0 || previouslyChecked.has(label);
        return `<label class="dim-option"><input type="checkbox" value="${label}" ${isChecked ? "checked" : ""}> ${label}</label>`;
      })
      .join("");
  }

  // Rebuilding the three containers above doesn't fire `change` events, so
  // their "Zaznacz wszystko" masters need an explicit resync now.
  downloadDimSelectAllSyncs.forEach((sync) => sync());
}

function checkedLabels(containerId) {
  return [...document.querySelectorAll(`#${containerId} input:checked`)].map((cb) => cb.value);
}

function resolveDimension(variable, dim, chosenKey) {
  const options = VARIABLE_META[variable][dim];
  return options.some((o) => o.key === chosenKey) ? chosenKey : options[0].key;
}

// ";" delimiter + "," decimals, not "," delimiter + "." decimals -- Excel's
// default list separator under Polish regional settings is ";", and its
// number parser only recognizes "," as a decimal mark. A "." decimal under
// that locale gets silently imported as TEXT (real values still display,
// just left-aligned and unusable in a formula/sum), and a "," delimiter
// mismatch on top of that makes an entire row collapse into one text cell
// with its escaping quotes left visible as stray marks. Only numbers get
// this treatment (bare, no quotes needed since neither "," nor ";" nor '"'
// can appear in one) -- text fields (teryt, names, labels) stay quoted
// exactly as before.
// English mode swaps to the convention English-locale Excel actually
// expects -- "," field delimiter, "." decimal mark -- rather than keeping
// the Polish-Excel-specific ";"/","  pairing from the comment above
// regardless of which language the rest of the page is in. Text fields stay
// quoted the same way either way (neither delimiter nor '"' can appear in a
// bare number, so only strings ever need escaping).
function csvField(v) {
  if (typeof v === "number") return state.lang === "en" ? String(v) : String(v).replace(".", ",");
  return `"${String(v).replace(/"/g, '""')}"`;
}

function triggerCsvDownload(rows, filename) {
  const delimiter = state.lang === "en" ? "," : ";";
  const csv = rows.map((r) => r.map(csvField).join(delimiter)).join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

async function downloadCsv() {
  const variables = [...document.querySelectorAll(".download-variables input:checked")].map((cb) => cb.value);
  if (variables.length === 0) {
    showError(t("err_select_variable"));
    return;
  }
  await Promise.all(variables.map(loadVariable));

  const chosenAgeGroups = checkedLabels("download-agegroup");
  const chosenMeasures = checkedLabels("download-measure");
  const chosenViews = checkedLabels("download-view");
  const yearFrom = document.getElementById("download-year-from").value;
  const yearTo = document.getElementById("download-year-to").value;

  // A variable exports every checked (age group x measure) combination it
  // actually has; if none of the checked labels apply to it, fall back to
  // its first option so checking e.g. only "Mediana" doesn't silently drop
  // variables that have no median.
  const matching = (options, chosen) => {
    const hits = options.filter((o) => chosen.includes(o.label));
    return hits.length ? hits : [options[0]];
  };

  const header = [...t("csv_header")];
  for (const viewKey of chosenViews) header.push(VIEWS[viewKey].csvSlug);
  const rows = [header];
  for (const variable of variables) {
    const data = loadedData[variable] || {};
    const meta = VARIABLE_META[variable];
    const levelLabel = LEVEL_LABELS[meta.levels[0].key];
    for (const ageGroupOpt of matching(meta.ageGroups, chosenAgeGroups)) {
      for (const measureOpt of matching(meta.measures, chosenMeasures)) {
        const key = sliceKey(ageGroupOpt.key, measureOpt.key);
        for (const teryt in data) {
          const name = displayName(teryt, nameForOrphanableTeryt(teryt));
          for (const year in data[teryt]) {
            const y = Number(year);
            if (yearFrom && y < Number(yearFrom)) continue;
            if (yearTo && y > Number(yearTo)) continue;
            const d = data[teryt][year][key];
            if (!d) continue;
            const row = [meta.label, levelLabel, ageGroupOpt.label, measureOpt.label, teryt, name, year, numOrBlank(d.k), numOrBlank(d.m), numOrBlank(d.t)];
            for (const viewKey of chosenViews) {
              const v = viewAppliesForCsv(viewKey, meta, measureOpt.key) ? VIEWS[viewKey].pick(d) : null;
              row.push(numOrBlank(v));
            }
            rows.push(row);
          }
        }
      }
    }
  }
  triggerCsvDownload(rows, t("csv_filename_main"));
}

// --- URL state ---
function updateUrl() {
  const params = new URLSearchParams();
  params.set("var", state.variable);
  params.set("view", state.view);
  params.set("year", state.year);
  params.set("level", state.level);
  params.set("agegroup", state.ageGroup);
  params.set("measure", state.measure);
  params.set("scale", state.colorScale);
  params.set("scaleScope", state.colorScaleScope);
  // Built from scratch (not preserving whatever was already in the query
  // string), so lang has to be re-added here too -- otherwise the very next
  // updateAll() after a language switch (this function's own caller) would
  // silently drop the "?lang=en" switchLanguage() just set.
  if (state.lang !== "pl") params.set("lang", state.lang);
  history.replaceState(null, "", "?" + params.toString());
}
async function restoreFromUrl() {
  const params = new URLSearchParams(location.search);
  if (params.has("var") && VARIABLE_META[params.get("var")]) state.variable = params.get("var");
  // The initial Promise.all in init() only loaded the default variable's
  // data (and its boundary level) -- if the URL points at a different
  // variable, both its data and (possibly) a different boundary level were
  // never fetched.
  try {
    await Promise.all([
      loadVariable(state.variable),
      ensureLevel(VARIABLE_META[state.variable].levels[0].key),
    ]);
  } catch (err) {
    showError(t("err_load_failed_link") + err.message);
    return;
  }

  state.view = defaultView(state.variable);
  if (params.has("view") && VIEWS[params.get("view")]) state.view = params.get("view");
  if (params.has("year")) state.year = Number(params.get("year"));
  if (params.has("level")) state.level = resolveDimension(state.variable, "levels", params.get("level"));
  if (params.has("agegroup")) state.ageGroup = resolveDimension(state.variable, "ageGroups", params.get("agegroup"));
  if (params.has("measure")) state.measure = resolveDimension(state.variable, "measures", params.get("measure"));
  if (params.has("scale") && COLOR_SCALES[params.get("scale")]) state.colorScale = params.get("scale");
  state.colorScaleScope = defaultColorScaleScope(state.variable);
  if (params.has("scaleScope") && SCALE_SCOPES[params.get("scaleScope")]) state.colorScaleScope = params.get("scaleScope");

  // The variable-select's options are topic-filtered -- if the URL points
  // at a variable outside the default topic, its key wouldn't even be a
  // valid <option> yet, and a bare `.value = state.variable` would fail
  // silently. Repopulate for the right topic first.
  const topic = VARIABLE_META[state.variable].topic;
  document.getElementById("topic-select").value = topic;
  populateVariableOptions(topic);
  document.getElementById("variable-select").value = state.variable;
  [...document.querySelectorAll("#view-buttons button")].forEach((b) => {
    b.classList.toggle("active", b.textContent === VIEWS[state.view].label);
  });
}

// --- Correlation tool ---
function pearson(xs, ys) {
  const n = xs.length;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, denX = 0, denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  return num / Math.sqrt(denX * denY);
}

function axisConfig(prefix) {
  return {
    variable: document.getElementById(`corr-${prefix}-var`).value,
    level: document.getElementById(`corr-${prefix}-level`).value,
    ageGroup: document.getElementById(`corr-${prefix}-agegroup`).value,
    measure: document.getElementById(`corr-${prefix}-measure`).value,
    year: document.getElementById(`corr-${prefix}-year`).value,
    view: document.getElementById(`corr-${prefix}-view`).value,
    log: document.getElementById(`corr-${prefix}-log`).checked,
  };
}

// Reuses the map's own VIEWS.pick() -- so "Widok" here offers exactly what
// the map's view buttons offer (Kobiety/Mężczyźni/Ogółem plus the
// inequality views: Różnica, Proporcja, % udziału), not just a raw sex.
function axisValue(cfg, teryt) {
  const series = loadedData[cfg.variable] && loadedData[cfg.variable][teryt];
  const yearData = series && series[cfg.year];
  const slice = yearData && yearData[sliceKey(cfg.ageGroup, cfg.measure)];
  if (!slice) return null;
  let v = VIEWS[cfg.view].pick(slice);
  if (!Number.isFinite(v)) return null;
  if (cfg.log) {
    if (v <= 0) return null; // log10 undefined for non-positive values
    v = Math.log10(v);
  }
  return v;
}

// The "generic, not worth showing in brackets" label list is Polish-text
// literals by construction (Wartość/Ósmoklasiści/Wiek produkcyjny), which
// would silently stop matching once these render in English -- listing
// both languages' text here keeps this correct once variables.en.js's
// translations of the same three labels ("Value"/"Eighth-graders"/"Working
// age") are actually flowing through meta.ageGroups/meta.measures, without
// needing this function to know about state.lang itself.
const AXIS_LABEL_GENERIC = new Set(["Wartość", "Value", "Ósmoklasiści", "Eighth-graders", "Wiek produkcyjny", "Working age"]);
function axisLabel(cfg) {
  const viewLabel = VIEWS[cfg.view].label;
  const meta = VARIABLE_META[cfg.variable];
  const ageGroupLabel = meta.ageGroups.find((o) => o.key === cfg.ageGroup).label;
  const measureLabel = meta.measures.find((o) => o.key === cfg.measure).label;
  const extra = [ageGroupLabel, measureLabel].filter((l) => !AXIS_LABEL_GENERIC.has(l));
  const extraStr = extra.length ? ` [${extra.join(", ")}]` : "";
  return `${cfg.log ? "log₁₀ " : ""}${meta.label}${extraStr} (${viewLabel}, ${cfg.year})`;
}

async function runCorrelation() {
  const cfgX = axisConfig("x");
  const cfgY = axisConfig("y");
  const coeffEl = document.getElementById("corr-coefficient");

  // Two variables at different levels can never share a real teryt -- worse,
  // powiat and podregion both use 4-digit codes (see levelOf's callers), so
  // a mismatched pair could silently join on a COINCIDENTALLY-matching
  // string between two unrelated real places instead of just finding "too
  // little data". Checked here at compare time, not by hiding options in
  // the Zmienna dropdowns (see corrVariablesFor's comment for why that used
  // to be the enforcement point, and why it was a real bug) -- every
  // variable stays selectable on both axes at all times.
  if (levelOf(cfgX.variable) !== levelOf(cfgY.variable)) {
    document.getElementById("corr-svg").innerHTML = "";
    lastCorrResult = null;
    const levelXLabel = LEVEL_LABELS[VARIABLE_META[cfgX.variable].levels[0].key];
    const levelYLabel = LEVEL_LABELS[VARIABLE_META[cfgY.variable].levels[0].key];
    coeffEl.textContent = t("err_corr_level_mismatch", levelXLabel, levelYLabel);
    return;
  }

  await Promise.all([loadVariable(cfgX.variable), loadVariable(cfgY.variable)]);

  const allTeryts = new Set([
    ...Object.keys(loadedData[cfgX.variable] || {}),
    ...Object.keys(loadedData[cfgY.variable] || {}),
  ]);
  const points = [];
  for (const teryt of allTeryts) {
    if (!(teryt in terytToName)) continue; // no map polygon -- same rule as updateRankings
    const x = axisValue(cfgX, teryt);
    const y = axisValue(cfgY, teryt);
    if (x !== null && y !== null) points.push({ x, y, name: displayName(teryt, terytToName[teryt]) });
  }

  const labelX = axisLabel(cfgX);
  const labelY = axisLabel(cfgY);
  renderScatter(points, labelX, labelY, cfgX.log, cfgY.log);
  lastCorrResult = { points, labelX, labelY, logX: cfgX.log, logY: cfgY.log };
  if (points.length < 2) {
    coeffEl.textContent = t("err_corr_not_enough_data");
    return;
  }
  const r = pearson(points.map((p) => p.x), points.map((p) => p.y));
  coeffEl.textContent = t("corr_coefficient_readout", formatPl(r, 3, true), points.length);
}

// Ticks for a linear axis: ~5 evenly spaced steps. For a log10 axis (values
// already log10-transformed upstream), ticks land on integer powers of 10
// within range, labeled with the back-transformed value (10, 100, 1 000...).
function computeTicks(min, max, isLog) {
  if (isLog) {
    const lo = Math.floor(min);
    const hi = Math.ceil(max);
    const ticks = [];
    for (let p = lo; p <= hi; p++) {
      ticks.push({ pos: p, label: formatPl(Math.pow(10, p)) });
    }
    return ticks;
  }
  const steps = 4;
  const ticks = [];
  for (let i = 0; i <= steps; i++) {
    const v = min + ((max - min) * i) / steps;
    ticks.push({ pos: v, label: formatPl(Number(v.toFixed(1))) });
  }
  return ticks;
}

// Chart-only geometry (axes, ticks, dots) shared by the live renderScatter()
// (lets the browser resolve CSS vars itself) and buildCorrExportSvg() (needs
// concrete colors baked in -- a standalone export file has no stylesheet to
// resolve var(--x) against). Returns just the inner markup at a fixed W x H,
// not a full <svg> -- callers place it at their own offset (the export
// version needs room for a title/coefficient/credit above and below).
function scatterChartSvg(points, labelX, labelY, isLogX, isLogY, colors) {
  const W = 520, H = 380, padL = 60, padB = 50, padT = 16, padR = 16;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const sx = (v) => padL + ((v - minX) / (maxX - minX || 1)) * (W - padL - padR);
  const sy = (v) => H - padB - ((v - minY) / (maxY - minY || 1)) * (H - padT - padB);

  const dots = points
    .map((p) => `<circle cx="${sx(p.x).toFixed(1)}" cy="${sy(p.y).toFixed(1)}" r="3.5" fill="${colors.dot}" fill-opacity="0.65"><title>${escapeXml(p.name)}: ${formatPl(p.x)}, ${formatPl(p.y)}</title></circle>`)
    .join("");

  const xTicks = computeTicks(minX, maxX, isLogX);
  const yTicks = computeTicks(minY, maxY, isLogY);
  const xTickSvg = xTicks
    .map((t) => {
      const px = sx(t.pos);
      return `<line x1="${px}" y1="${H - padB}" x2="${px}" y2="${H - padB + 4}" stroke="${colors.text}" />
              <text x="${px}" y="${H - padB + 16}" text-anchor="middle" font-size="10" fill="${colors.text}">${t.label}</text>`;
    })
    .join("");
  const yTickSvg = yTicks
    .map((t) => {
      const py = sy(t.pos);
      return `<line x1="${padL - 4}" y1="${py}" x2="${padL}" y2="${py}" stroke="${colors.text}" />
              <text x="${padL - 8}" y="${py + 3}" text-anchor="end" font-size="10" fill="${colors.text}">${t.label}</text>`;
    })
    .join("");

  const body = `
    <line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="${colors.hairline}" />
    <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="${colors.hairline}" />
    ${xTickSvg}
    ${yTickSvg}
    <text x="${(padL + W - padR) / 2}" y="${H - 6}" text-anchor="middle" font-size="11" fill="${colors.text}">${escapeXml(labelX)}</text>
    <text x="14" y="${(padT + H - padB) / 2}" text-anchor="middle" font-size="11" fill="${colors.text}" transform="rotate(-90 14 ${(padT + H - padB) / 2})">${escapeXml(labelY)}</text>
    ${dots}
  `;
  return { body, width: W, height: H };
}

// Tick text/marks use --text-secondary, not --muted -- muted is calibrated
// for de-emphasized UI chrome, not for numbers someone actually needs to
// read off a chart. Confirmed by eye in dark mode: --muted (#898781 on
// both themes) was legible by contrast-ratio math but genuinely hard to
// read in practice at 9px; --text-secondary is much lighter in dark mode
// (#c3c2b7) and reads clearly.
function renderScatter(points, labelX, labelY, isLogX, isLogY) {
  const svg = document.getElementById("corr-svg");
  const { body, width, height } = scatterChartSvg(points, labelX, labelY, isLogX, isLogY, {
    dot: "#2a78d6",
    text: "var(--text-secondary)",
    hairline: "var(--hairline)",
  });
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.innerHTML = body;
}

// Standalone export version of the scatter plot -- title + coefficient
// readout + chart + credit line, all colors resolved to concrete values
// (see scatterChartSvg's comment) so the file renders correctly with no
// stylesheet. Returns null if nothing has been successfully compared yet
// (lastCorrResult only gets set by a real, same-level runCorrelation()).
function buildCorrExportSvg({ pixelScale = 1 } = {}) {
  if (!lastCorrResult) return null;
  const { points, labelX, labelY, logX, logY } = lastCorrResult;

  const cs = getComputedStyle(document.documentElement);
  const pageColor = cs.getPropertyValue("--page").trim();
  const textColor = cs.getPropertyValue("--text-secondary").trim();
  const titleColor = cs.getPropertyValue("--text-primary").trim();
  const hairlineColor = cs.getPropertyValue("--hairline").trim();

  const { body, width, height } = scatterChartSvg(points, labelX, labelY, logX, logY, { dot: "#2a78d6", text: textColor, hairline: hairlineColor });

  // Title matches the subtitle's OLD size (13px), subtitle matches the
  // chart's own axis-label size (11px) -- per explicit user request, the
  // title/coefficient readout were disproportionately large next to the
  // chart itself.
  const titleText = t("correlation_heading");
  const titleFontSize = 13;
  const titleH = 24;
  const coeffText = document.getElementById("corr-coefficient").textContent || "";
  const coeffFontSize = 11;
  const coeffH = coeffText ? 18 : 0;
  const creditText = t("export_watermark");
  const creditH = 30;

  const totalW = width;
  const totalH = titleH + coeffH + height + creditH;

  const coeffSvg = coeffText
    ? `<text x="${totalW / 2}" y="${titleH + coeffFontSize}" font-size="${coeffFontSize}" font-family="system-ui, sans-serif" fill="${textColor}" text-anchor="middle">${escapeXml(coeffText)}</text>`
    : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(totalW * pixelScale)}" height="${Math.round(totalH * pixelScale)}" viewBox="0 0 ${totalW} ${totalH}">
    <rect x="0" y="0" width="${totalW}" height="${totalH}" fill="${pageColor}" />
    <text x="${totalW / 2}" y="${titleFontSize + 6}" font-size="${titleFontSize}" font-weight="600" font-family="system-ui, sans-serif" fill="${titleColor}" text-anchor="middle">${escapeXml(titleText)}</text>
    ${coeffSvg}
    <g transform="translate(0, ${titleH + coeffH})">${body}</g>
    <text x="${totalW / 2}" y="${titleH + coeffH + height + 20}" font-size="11" font-family="system-ui, sans-serif" fill="${textColor}" text-anchor="middle">${escapeXml(creditText)}</text>
  </svg>`;
}

function corrExportFileBaseName() {
  if (!lastCorrResult) return "korelacja";
  const slug = `${lastCorrResult.labelX}_vs_${lastCorrResult.labelY}`
    .toLowerCase()
    .replace(/[^a-z0-9ąćęłńóśźż]+/gi, "_")
    .replace(/^_+|_+$/g, "");
  return `korelacja_${slug}`;
}

function exportCorrSvg() {
  const svg = buildCorrExportSvg({ pixelScale: 1 });
  if (!svg) {
    showError(t("err_corr_run_first"));
    return;
  }
  downloadBlob(`${corrExportFileBaseName()}.svg`, new Blob([svg], { type: "image/svg+xml" }));
}

// Same off-DOM <img> + <canvas> rasterization exportMapPng() uses -- see its
// comment for why this is safe with no extra dependency (every resource
// inside the SVG is inline, so the canvas is never tainted).
function exportCorrPng() {
  const svg = buildCorrExportSvg({ pixelScale: 2 });
  if (!svg) {
    showError(t("err_corr_run_first"));
    return;
  }
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
  const img = new Image();
  img.onload = () => {
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    canvas.getContext("2d").drawImage(img, 0, 0);
    URL.revokeObjectURL(url);
    canvas.toBlob((blob) => downloadBlob(`${corrExportFileBaseName()}.png`, blob), "image/png");
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    showError(t("err_png_failed"));
  };
  img.src = url;
}

document.addEventListener("DOMContentLoaded", () => {
  document.getElementById("download-btn").addEventListener("click", downloadCsv);
  document.getElementById("corr-run").addEventListener("click", runCorrelation);
  document.getElementById("export-png-btn").addEventListener("click", exportMapPng);
  document.getElementById("export-svg-btn").addEventListener("click", exportMapSvg);
  document.getElementById("corr-export-png-btn").addEventListener("click", exportCorrPng);
  document.getElementById("corr-export-svg-btn").addEventListener("click", exportCorrSvg);
  document.getElementById("gif-export-btn").addEventListener("click", exportChangeGif);
  init();
});
