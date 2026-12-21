'use strict';
/**
 * Working out which inspection form a part needs from its description and
 * the part catalogue.
 *
 * Everything here is a pure function over data the caller loads (templates,
 * catalogue rows, the description), so the rules are tested without a
 * database. routes/part-classifications.js adds the saved, user-confirmed
 * classification, which always comes first.
 *
 * Reading a description
 * ---------------------
 * 1. Normalise: upper case, punctuation/dashes/slashes become spaces, single
 *    spaces ("Cyl.Hd", "CYL-HD", "cyl  hd" are all CYL HD).
 * 2. Expand abbreviations word by word (INJ → INJECTOR, BRG → BEARING …) and
 *    read simple plurals as the singular.
 * 3. Match whole words and phrases from the vocabulary. A word never matches
 *    inside another word: RING does not match SPRING, PIN does not match
 *    PINION, CAM does not match CAMERA.
 * 4. A phrase that lies wholly inside a longer recognised component name is
 *    part of that name, not a separate component: CAM inside CAM BEARING,
 *    INJECTOR inside INJECTOR GASKET, CYLINDER HEAD inside CYLINDER HEAD
 *    GASKET. This only decides what the words name. It never ranks one form
 *    above another — names that overlap without one containing the other are
 *    all kept, and anything left with more than one reading is put to the user.
 *
 * Kinds of vocabulary entry
 * -------------------------
 *  form         names one component type ("CAM BEARING" → cam_bearing)
 *  generic      a word several forms share ("BEARING" → main, cam or rod
 *               bearing); never selects a form on its own
 *  unsupported  a diesel engine component with no dedicated form ("INJECTOR
 *               GASKET", "VALVE GUIDE"); never loads the parent component's
 *               form, and suggests Miscellaneous
 *
 * Terms are also derived from each active form's component type and title, so
 * a form an administrator builds later is recognised without a code change.
 * A component type whose forms are all retired is treated as unsupported.
 *
 * The decision (classify)
 * -----------------------
 *  catalogue lists one form, description names nothing      → load it
 *  catalogue lists one form, description agrees             → load it
 *  catalogue lists one form, description names other things → ask
 *  catalogue lists several different forms                  → ask
 *  no catalogue form, description names one component type
 *    that has exactly one active form, nothing else         → load it
 *  anything else (several types, generic word, unsupported
 *    component, nothing recognised)                         → ask
 *
 * No result depends on the order of words, the length of a word, or the
 * order templates or catalogue rows arrive in.
 */

const MISC_FORM_NO = 'PDI-IQI-MISC';

// ── Vocabulary ───────────────────────────────────────────────────────────────

// Abbreviations and spellings, one word at a time. Values are canonical words.
const WORD_SYNONYMS = {
  INJ: 'INJECTOR', INJR: 'INJECTOR', INJECT: 'INJECTOR', INJECTR: 'INJECTOR', INJCTR: 'INJECTOR',
  CYL: 'CYLINDER', CYLNDR: 'CYLINDER',
  BRG: 'BEARING', BRNG: 'BEARING',
  CONN: 'CONNECTING', CONNECT: 'CONNECTING',
  CONROD: 'CONNECTING ROD',
  CAMSHFT: 'CAMSHAFT',
  CRNK: 'CRANK', CRANKSHFT: 'CRANKSHAFT',
  TRBO: 'TURBO',
  TSTAT: 'THERMOSTAT', THERMO: 'THERMOSTAT',
  WTR: 'WATER',
  EXH: 'EXHAUST', EXHST: 'EXHAUST',
  MANIF: 'MANIFOLD', MANF: 'MANIFOLD', MNFLD: 'MANIFOLD', MANFLD: 'MANIFOLD',
  LNR: 'LINER',
  PSTN: 'PISTON', PIST: 'PISTON',
  VLV: 'VALVE',
  GSKT: 'GASKET', GSK: 'GASKET', GKT: 'GASKET',
  NOZ: 'NOZZLE', NZL: 'NOZZLE',
  RKR: 'ROCKER',
  SHFT: 'SHAFT',
  CLR: 'COOLER',
  SLV: 'SLEEVE',
  WSHR: 'WASHER',
  THRST: 'THRUST',
  HSG: 'HOUSING',
  FLYWHL: 'FLYWHEEL',
  DAMPER: 'DAMPENER', DAMPNER: 'DAMPENER',
  BLK: 'BLOCK',
  ORING: 'O RING',
  HOLDDOWN: 'HOLD DOWN',
  OILCOOLER: 'OIL COOLER',
  WATERPUMP: 'WATER PUMP',
  PUSHROD: 'PUSH ROD',
  BUSHG: 'BUSHING', BSHG: 'BUSHING',
};

// Component types with an inspection form, and the phrases that name them.
// Phrases are written in canonical words (after WORD_SYNONYMS).
const FORM_TERMS = {
  piston: ['PISTON'],
  cylinder_liner: ['CYLINDER LINER', 'LINER', 'CYLINDER SLEEVE', 'WET SLEEVE', 'DRY SLEEVE'],
  piston_pin: ['PISTON PIN', 'WRIST PIN', 'GUDGEON PIN'],
  piston_ring: ['PISTON RING', 'RING SET', 'PISTON RING SET', 'COMPRESSION RING', 'OIL CONTROL RING'],
  cylinder_head: ['CYLINDER HEAD', 'CYLINDER HD', 'HEAD'],
  camshaft: ['CAMSHAFT', 'CAM SHAFT', 'CAM'],
  radiator: ['RADIATOR'],
  clutch: ['CLUTCH'],
  oil_cooler: ['OIL COOLER'],
  turbocharger: ['TURBOCHARGER', 'TURBO CHARGER', 'TURBO'],
  fuel_injector: ['FUEL INJECTOR', 'INJECTOR'],
  cylinder_block: ['CYLINDER BLOCK', 'ENGINE BLOCK', 'BLOCK'],
  crankshaft: ['CRANKSHAFT', 'CRANK SHAFT', 'CRANK'],
  dampener: ['DAMPENER', 'VIBRATION DAMPENER', 'HARMONIC BALANCER'],
  exhaust_manifold_spacer: ['EXHAUST MANIFOLD SPACER', 'MANIFOLD SPACER'],
  piston_oiler: ['PISTON OILER', 'OILER'],
  piston_oiler_bolt: ['PISTON OILER BOLT', 'OILER BOLT'],
  rocker_shaft: ['ROCKER SHAFT', 'ROCKER ARM SHAFT'],
  connecting_rod_bearing: ['CONNECTING ROD BEARING', 'CON ROD BEARING', 'ROD BEARING'],
  spacer_plate: ['SPACER PLATE'],
  thermostat: ['THERMOSTAT', 'T STAT'],
  thrust_washer: ['THRUST WASHER'],
  water_pump: ['WATER PUMP'],
  flywheel: ['FLYWHEEL', 'FLY WHEEL'],
  stud_kit: ['STUD KIT', 'HEAD STUD KIT', 'HEAD STUD'],
  main_bearing: ['MAIN BEARING'],
  cam_bearing: ['CAM BEARING', 'CAMSHAFT BEARING', 'CAM BUSHING', 'CAMSHAFT BUSHING'],
  connecting_rod: ['CONNECTING ROD', 'CON ROD'],
};

// Words several forms share. They suggest those forms but never select one.
const GENERIC_TERMS = {
  BEARING: ['main_bearing', 'cam_bearing', 'connecting_rod_bearing'],
  SLEEVE: ['cylinder_liner', 'cam_bearing'],
  BUSHING: ['cam_bearing'],
  SPACER: ['spacer_plate', 'exhaust_manifold_spacer'],
  RING: ['piston_ring'],
  PIN: ['piston_pin'],
  ROD: ['connecting_rod'],
  SHAFT: ['camshaft', 'crankshaft', 'rocker_shaft'],
  PUMP: ['water_pump'],
  COOLER: ['oil_cooler'],
  WASHER: ['thrust_washer'],
  STUD: ['stud_kit'],
  PLATE: ['spacer_plate'],
};

// Diesel engine components with no dedicated inspection form. Their words must
// not load the form of the component they belong to (an injector gasket is
// not a fuel injector).
const UNSUPPORTED_TERMS = [
  // Injector hardware
  'INJECTOR GASKET', 'INJECTOR O RING', 'INJECTOR SEAL', 'INJECTOR SEAL KIT', 'INJECTOR SLEEVE',
  'INJECTOR CUP', 'INJECTOR TUBE', 'INJECTOR NOZZLE', 'INJECTOR HOLD DOWN', 'INJECTOR CLAMP',
  'INJECTOR WASHER', 'INJECTOR LINE', 'INJECTOR HARNESS', 'INJECTOR BOLT', 'INJECTOR SPRING',
  'INJECTOR ADAPTER', 'INJECTOR CONNECTOR',
  'FUEL LINE', 'FUEL PUMP', 'FUEL FILTER', 'INJECTION PUMP', 'FUEL INJECTION PUMP',
  // Camshaft and valve train
  'CAMSHAFT SEAL', 'CAMSHAFT GEAR', 'CAMSHAFT FOLLOWER', 'CAMSHAFT SENSOR', 'CAMSHAFT THRUST PLATE',
  'VALVE GUIDE', 'VALVE SEAT', 'VALVE SEAT INSERT', 'VALVE SPRING', 'VALVE STEM SEAL', 'VALVE SEAL',
  'VALVE COVER', 'VALVE COVER GASKET', 'VALVE KEEPER', 'VALVE RETAINER', 'VALVE BRIDGE',
  'ROCKER ARM', 'ROCKER COVER', 'PUSH ROD', 'LIFTER', 'TAPPET',
  // Turbocharger hardware
  'TURBO GASKET', 'TURBO DRAIN TUBE', 'TURBO OIL LINE', 'TURBO OIL DRAIN', 'TURBO CLAMP', 'TURBO STUD',
  'TURBO HOSE', 'TURBO ACTUATOR',
  // Cylinder head hardware
  'CYLINDER HEAD GASKET', 'CYLINDER HEAD BOLT', 'FIRE RING', 'CUP PLUG', 'EXPANSION PLUG',
  // Piston and liner hardware
  'PISTON COOLING NOZZLE', 'PISTON COOLING JET', 'PISTON COOLING TUBE', 'PISTON PIN BUSHING',
  'PISTON PIN RETAINER', 'PIN RETAINER', 'PIN BUSHING', 'SNAP RING', 'CIRCLIP',
  'CYLINDER LINER SEAL', 'CYLINDER LINER O RING', 'CYLINDER LINER SHIM', 'LINER SEAL RING',
  // Bearings, crankshaft and block hardware
  'BEARING SPACER', 'MAIN BEARING CAP', 'MAIN CAP', 'MAIN BOLT', 'MAIN BEARING BOLT',
  'CONNECTING ROD BOLT', 'CONNECTING ROD BUSHING',
  'CRANKSHAFT SEAL', 'FRONT CRANKSHAFT SEAL', 'REAR MAIN SEAL', 'REAR SEAL', 'FRONT SEAL',
  'CRANKSHAFT GEAR', 'CRANKSHAFT PULLEY', 'BLOCK HEATER',
  'FLYWHEEL HOUSING', 'FLYWHEEL RING GEAR', 'RING GEAR', 'PILOT BEARING',
  // Manifolds, cooling and lubrication
  'EXHAUST MANIFOLD', 'EXHAUST MANIFOLD GASKET', 'INTAKE MANIFOLD', 'INTAKE MANIFOLD GASKET',
  'MANIFOLD GASKET', 'OIL COOLER GASKET', 'WATER PUMP GASKET', 'THERMOSTAT HOUSING',
  'THERMOSTAT GASKET', 'THERMOSTAT SEAL', 'RADIATOR CAP', 'RADIATOR HOSE',
  'EGR COOLER', 'EGR VALVE', 'CHARGE AIR COOLER', 'AFTERCOOLER',
  'OIL PAN', 'OIL PAN GASKET', 'OIL PUMP', 'OIL FILTER', 'FRONT COVER', 'TIMING COVER',
  'GEAR HOUSING', 'IDLER GEAR', 'IDLER PULLEY', 'FAN HUB',
  // General hardware, seals and kits
  'GASKET', 'GASKET KIT', 'GASKET SET', 'SEAL', 'O RING', 'SEAL RING', 'NOZZLE', 'HOLD DOWN',
  'BOLT', 'SCREW', 'NUT', 'CLAMP', 'HOSE', 'SENSOR', 'BRACKET', 'COVER', 'PLUG', 'SPRING', 'GEAR',
  'PULLEY', 'BELT', 'TUBE', 'FILTER', 'HOUSING', 'SHIM', 'KEEPER', 'RETAINER', 'GROMMET', 'DOWEL',
  'DOWEL PIN', 'FITTING', 'HARNESS', 'KIT', 'OVERHAUL KIT', 'INFRAME KIT', 'CUP', 'ADAPTER',
  'CONNECTOR', 'ELBOW', 'HEATER', 'FAN',
];

// Unsupported components whose part is closely related to an existing form:
// the dialog suggests that form alongside Miscellaneous, but never loads it.
const UNSUPPORTED_RELATED = {
  'PISTON COOLING NOZZLE': ['piston_oiler'],
  'PISTON COOLING JET': ['piston_oiler'],
};

// Other ways of writing the leading component of an unsupported phrase, so
// "FUEL INJECTOR NOZZLE", "CAM SEAL" and "HEAD GASKET" are recognised as the
// same components as "INJECTOR NOZZLE", "CAMSHAFT SEAL" and "CYLINDER HEAD GASKET".
const LEADING_ALIASES = [
  ['INJECTOR', ['FUEL INJECTOR']],
  ['CAMSHAFT', ['CAM']],
  ['TURBO', ['TURBOCHARGER']],
  ['CYLINDER HEAD', ['HEAD']],
  ['CYLINDER LINER', ['LINER']],
  ['CRANKSHAFT', ['CRANK']],
  ['CONNECTING ROD', ['CON ROD', 'ROD']],
];

// Words shown in their usual written form in labels.
const LABEL_WORDS = { O: 'O', EGR: 'EGR', 'O RING': 'O-Ring', 'T STAT': 'T-Stat' };

// ── Normalisation ────────────────────────────────────────────────────────────

/** Upper case, punctuation → spaces, single-spaced. */
function normalizeText(text) {
  return String(text ?? '')
    .replace(/['’]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

/** The key a part number is stored and compared under: trimmed, upper case. */
function partNumberKey(partNumber) {
  return String(partNumber ?? '').trim().toUpperCase();
}

function titleCase(phrase) {
  if (LABEL_WORDS[phrase]) return LABEL_WORDS[phrase];
  let s = phrase.split(' ')
    .map(w => (LABEL_WORDS[w] ? LABEL_WORDS[w] : w.charAt(0) + w.slice(1).toLowerCase()))
    .join(' ');
  s = s.replace(/\bO Ring\b/g, 'O-Ring');
  return s;
}

/** The short name of a form: its title after the dash, else the title. */
function formLabel(template) {
  const title = String(template?.title || '').trim();
  const parts = title.split(/\s+[—–]\s+/);
  const suffix = parts.length > 1 ? parts[parts.length - 1] : title;
  return suffix || String(template?.form_no || '');
}

const isMisc = (t) => String(t?.form_no || '').trim().toUpperCase() === MISC_FORM_NO;
const isActive = (t) => t && (t.active === undefined || t.active === null || Number(t.active) === 1 || t.active === true);

/** The newest revision among templates sharing a form number. */
function newestRevision(list) {
  return [...list].sort((a, b) =>
    (Number(b.version) || 1) - (Number(a.version) || 1)
    || String(b.created_at || '').localeCompare(String(a.created_at || ''))
    || String(a.id).localeCompare(String(b.id))
  )[0] || null;
}

/** The active template for a form number (newest revision), or null. */
function activeTemplateForForm(templates, formNo) {
  const key = String(formNo ?? '').trim().toUpperCase();
  if (!key) return null;
  return newestRevision((templates || []).filter(t => isActive(t) && String(t.form_no || '').trim().toUpperCase() === key));
}

// ── Vocabulary assembly ──────────────────────────────────────────────────────

function phraseWords(phrase) {
  return normalizeText(phrase).split(' ').filter(Boolean);
}

function withLeadingAliases(phrase) {
  const out = [phrase];
  for (const [lead, aliases] of LEADING_ALIASES) {
    if (phrase.startsWith(`${lead} `)) {
      for (const alias of aliases) out.push(alias + phrase.slice(lead.length));
    }
  }
  return out;
}

/**
 * The vocabulary for a set of templates: built-in terms plus terms derived
 * from each active form's component type and title. Returns
 * { entries: Map<phrase, entry>, words: Set<word>, byFirst: Map<word, entry[]> }.
 */
function buildVocabulary(templates = []) {
  const entries = new Map();
  const put = (phrase, entry) => {
    const key = phraseWords(phrase).join(' ');
    if (!key) return;
    const existing = entries.get(key);
    if (!existing) { entries.set(key, { phrase: key, label: titleCase(key), related: [], ...entry }); return; }
    // The same phrase from two sources: merge rather than let either win.
    if (entry.kind === 'form' && existing.kind === 'unsupported') {
      entries.set(key, { ...existing, kind: 'form', types: [...entry.types] });
    } else if (entry.kind === 'form' && existing.kind === 'form') {
      existing.types = [...new Set([...existing.types, ...entry.types])];
      if (existing.types.length > 1) existing.kind = 'generic';
    } else if (entry.kind === 'form' && existing.kind === 'generic') {
      existing.types = [...new Set([...existing.types, ...entry.types])];
    }
  };

  for (const [type, phrases] of Object.entries(FORM_TERMS)) {
    // Every spelling of a component is labelled with its standard name.
    const label = titleCase(phrases[0]);
    for (const p of phrases) put(p, { kind: 'form', types: [type], label });
  }
  for (const [p, types] of Object.entries(GENERIC_TERMS)) put(p, { kind: 'generic', types: [...types] });
  for (const base of UNSUPPORTED_TERMS) {
    for (const p of withLeadingAliases(base)) {
      put(p, { kind: 'unsupported', types: [], related: UNSUPPORTED_RELATED[base] || [] });
    }
  }

  // Terms derived from the forms themselves.
  for (const t of templates || []) {
    if (!isActive(t) || isMisc(t)) continue;
    const type = String(t.component_type || '').trim();
    if (!type) continue;
    const fromType = canonicalPhrase(type.replace(/_/g, ' '));
    const fromTitle = canonicalPhrase(formLabel(t).replace(/\([^)]*\)/g, ' '));
    for (const p of [fromType, fromTitle]) {
      if (p && !(entries.get(p)?.kind === 'form' && entries.get(p).types.includes(type))) {
        put(p, { kind: 'form', types: [type] });
      }
    }
  }

  const words = new Set();
  const byFirst = new Map();
  for (const entry of entries.values()) {
    const ws = entry.phrase.split(' ');
    ws.forEach(w => words.add(w));
    if (!byFirst.has(ws[0])) byFirst.set(ws[0], []);
    byFirst.get(ws[0]).push(entry);
  }
  return { entries, words, byFirst };
}

/** A phrase written in canonical words (synonyms applied, no vocabulary needed). */
function canonicalPhrase(text) {
  return normalizeText(text).split(' ').filter(Boolean)
    .map(w => WORD_SYNONYMS[w] || w).join(' ');
}

// ── Matching ─────────────────────────────────────────────────────────────────

/** One canonical word (or phrase) for a written word. */
function canonicalWord(word, vocabWords) {
  if (WORD_SYNONYMS[word]) return WORD_SYNONYMS[word];
  if (vocabWords.has(word)) return word;
  if (word.length > 3 && word.endsWith('S')) {
    const singular = word.slice(0, -1);
    if (WORD_SYNONYMS[singular]) return WORD_SYNONYMS[singular];
    if (vocabWords.has(singular)) return singular;
  }
  return word;
}

/** Canonical words of a text, each with the written word it came from. */
function tokenize(text, vocab) {
  const written = String(text ?? '').replace(/['’]/g, '').split(/[^A-Za-z0-9]+/).filter(Boolean);
  const tokens = [];
  written.forEach((w, src) => {
    for (const c of canonicalWord(w.toUpperCase(), vocab.words).split(' ')) {
      tokens.push({ word: c, src, written: w });
    }
  });
  return tokens;
}

/**
 * The components a description names: [{ phrase, label, kind, types,
 * related, words }]. `words` are the description's own words that matched.
 */
function findMentions(text, vocab) {
  const tokens = tokenize(text, vocab);
  const found = [];
  for (let i = 0; i < tokens.length; i++) {
    for (const entry of vocab.byFirst.get(tokens[i].word) || []) {
      const ws = entry.phrase.split(' ');
      if (i + ws.length > tokens.length) continue;
      if (ws.every((w, k) => tokens[i + k].word === w)) {
        found.push({ entry, start: i, end: i + ws.length - 1 });
      }
    }
  }
  // A phrase wholly inside a longer recognised name is part of that name.
  const kept = found.filter(a => !found.some(b =>
    b !== a && b.start <= a.start && b.end >= a.end && (b.end - b.start) > (a.end - a.start)
  ));
  const byPhrase = new Map();
  for (const occ of kept) {
    const srcs = [...new Set(tokens.slice(occ.start, occ.end + 1).map(t => t.src))];
    const written = srcs.map(s => tokens.find(t => t.src === s).written).join(' ');
    const m = byPhrase.get(occ.entry.phrase);
    if (m) { if (!m.words.includes(written)) m.words.push(written); continue; }
    byPhrase.set(occ.entry.phrase, {
      phrase: occ.entry.phrase,
      label: occ.entry.label,
      kind: occ.entry.kind,
      types: [...occ.entry.types],
      related: [...(occ.entry.related || [])],
      words: [written],
    });
  }
  return [...byPhrase.values()].sort((a, b) => a.phrase.localeCompare(b.phrase));
}

// ── Classification ───────────────────────────────────────────────────────────

function publicTemplate(t) {
  if (!t) return null;
  return {
    id: t.id,
    form_no: t.form_no,
    title: t.title,
    label: formLabel(t),
    component_type: t.component_type,
    revision: t.revision || '',
  };
}

function joinLabels(labels) {
  const l = labels.map(x => `“${x}”`);
  if (l.length <= 1) return l.join('');
  return `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`;
}

/**
 * Decide which form a part needs.
 *
 *   description         the part description (a string, or several strings
 *                       when the catalogue holds more than one)
 *   templates           every template (active and retired); only active
 *                       forms are ever offered
 *   catalogueTemplates  the active templates the part's catalogue rows map to
 *
 * Returns { status: 'matched' | 'prompt', reason, source, template,
 *   candidates, suggest_misc, mentions, message }.
 */
function classify({ description, templates = [], catalogueTemplates = [] } = {}) {
  const active = (templates || []).filter(t => isActive(t) && !isMisc(t));
  const formsByType = new Map();
  for (const t of active) {
    const type = String(t.component_type || '').trim();
    if (!formsByType.has(type)) formsByType.set(type, new Map());
    // One entry per form number: the newest revision.
    const byForm = formsByType.get(type);
    const prev = byForm.get(t.form_no);
    byForm.set(t.form_no, prev ? newestRevision([prev, t]) : t);
  }
  const formsFor = (type) => [...(formsByType.get(type)?.values() || [])];

  const vocab = buildVocabulary(templates);
  const texts = (Array.isArray(description) ? description : [description])
    .map(d => String(d ?? '').trim()).filter(Boolean);
  const mentionMap = new Map();
  for (const text of texts) {
    for (const m of findMentions(text, vocab)) {
      const prev = mentionMap.get(m.phrase);
      if (prev) prev.words = [...new Set([...prev.words, ...m.words])];
      else mentionMap.set(m.phrase, m);
    }
  }
  // A component type with no active form cannot be inspected on its own form.
  const mentions = [...mentionMap.values()].map((m) => {
    if (m.kind === 'unsupported') return m;
    const types = m.types.filter(t => formsFor(t).length > 0);
    if (types.length === 0) return { ...m, kind: 'unsupported', types: [], retired_types: m.types };
    return { ...m, types };
  }).sort((a, b) => a.phrase.localeCompare(b.phrase));

  const catalogue = [];
  const seenForms = new Set();
  for (const t of catalogueTemplates || []) {
    if (!t || seenForms.has(t.form_no)) continue;
    seenForms.add(t.form_no);
    catalogue.push(t);
  }
  catalogue.sort((a, b) => String(a.form_no).localeCompare(String(b.form_no)));

  const unsupported = mentions.filter(m => m.kind === 'unsupported');
  const suggestMisc = unsupported.length > 0;

  // Every form a reading of this part could need, with why it is offered.
  const candidates = new Map();
  const offer = (t, source, words = []) => {
    if (!t) return;
    const c = candidates.get(t.form_no) || { ...publicTemplate(t), template_id: t.id, sources: [], matched_words: [] };
    if (!c.sources.includes(source)) c.sources.push(source);
    for (const w of words) if (!c.matched_words.includes(w)) c.matched_words.push(w);
    candidates.set(t.form_no, c);
  };
  for (const t of catalogue) offer(t, 'catalogue');
  for (const m of mentions) {
    for (const type of m.types) for (const t of formsFor(type)) offer(t, 'description', m.words);
    for (const type of m.related || []) for (const t of formsFor(type)) offer(t, 'related', m.words);
  }
  const candidateList = [...candidates.values()].sort((a, b) => String(a.form_no).localeCompare(String(b.form_no)));

  const result = (status, reason, extra = {}) => ({
    status,
    reason,
    source: null,
    template: null,
    candidates: status === 'prompt' ? candidateList : [],
    suggest_misc: status === 'prompt' ? suggestMisc : false,
    mentions: mentions.map(m => ({ label: m.label, kind: m.kind, words: m.words })),
    message: '',
    ...extra,
  });

  const unsupportedNote = unsupported.length
    ? `${joinLabels(unsupported.map(m => m.label))} ${unsupported.length > 1 ? 'have' : 'has'} no dedicated inspection form.`
    : '';
  const mentionLabels = joinLabels(mentions.map(m => m.label));

  // ── The part catalogue lists the part ──
  if (catalogue.length > 1) {
    return result('prompt', 'catalogue_multiple', {
      message: `This part number is listed under more than one inspection form in the part catalogue (${catalogue.map(t => t.form_no).join(', ')}).`,
    });
  }
  if (catalogue.length === 1) {
    const c = catalogue[0];
    if (mentions.length === 0) {
      return result('matched', 'catalogue', { source: 'catalogue', template: publicTemplate(c) });
    }
    const agrees = mentions.every(m => m.kind !== 'unsupported' && m.types.includes(c.component_type));
    if (agrees) {
      return result('matched', 'catalogue_and_description', { source: 'catalogue_and_description', template: publicTemplate(c) });
    }
    return result('prompt', 'catalogue_conflict', {
      message: `The part catalogue lists this part as ${formLabel(c)} (${c.form_no}), but the description mentions ${mentionLabels}.${unsupportedNote ? ` ${unsupportedNote}` : ''}`,
    });
  }

  // ── Description only ──
  if (mentions.length === 0) {
    return result('prompt', 'no_match', {
      message: texts.length
        ? 'No inspection type could be identified from the description.'
        : 'There is no part description to identify the inspection type from.',
    });
  }
  if (unsupported.length) {
    const others = mentions.filter(m => m.kind !== 'unsupported');
    return result('prompt', 'unsupported_component', {
      message: others.length
        ? `${unsupportedNote} The description also mentions ${joinLabels(others.map(m => m.label))}.`
        : unsupportedNote,
    });
  }
  const generic = mentions.filter(m => m.kind === 'generic');
  const types = new Set(mentions.flatMap(m => m.types));
  if (generic.length === 0 && types.size === 1) {
    const [type] = types;
    const forms = formsFor(type);
    if (forms.length === 1) {
      return result('matched', 'description', { source: 'description', template: publicTemplate(forms[0]) });
    }
    return result('prompt', 'multiple_forms', {
      message: `More than one active inspection form exists for ${joinLabels(mentions.map(m => m.label))}.`,
    });
  }
  if (mentions.length === 1 && generic.length === 1) {
    return result('prompt', 'generic_term', {
      message: `${joinLabels([generic[0].label])} on its own does not identify one inspection type.`,
    });
  }
  return result('prompt', 'multiple_types', {
    message: `The description mentions more than one component: ${mentionLabels}.`,
  });
}

// ── Excel import: the Product Type column ────────────────────────────────────

/**
 * Resolve a spreadsheet Product Type cell to one active form.
 *
 *   1. exact form number (an inactive form number is reported, not guessed)
 *   2. exact form name: component type, title, or the title's short name
 *   3. the description vocabulary (abbreviations, synonyms, whole words)
 *
 * Returns { status: 'matched' | 'ambiguous' | 'unmatched', template, method,
 *   candidates, reason }.
 */
function classifyProductType(raw, templates = []) {
  const text = String(raw ?? '').trim();
  const all = templates || [];
  const active = all.filter(t => isActive(t) && !isMisc(t));
  const out = (status, extra) => ({ status, template: null, method: null, candidates: [], reason: '', ...extra });
  const cand = (list) => list.map(t => ({ form_no: t.form_no, label: formLabel(t) }));

  if (!text) return out('unmatched', { reason: 'Product Type is blank.' });

  // 1. Exact form number.
  const formKey = text.toUpperCase();
  const byFormNo = all.filter(t => String(t.form_no || '').trim().toUpperCase() === formKey);
  if (byFormNo.length) {
    if (byFormNo.some(isMisc)) {
      return out('unmatched', { reason: `${text} is the one-off Miscellaneous form and cannot be a catalogue product type.` });
    }
    const current = activeTemplateForForm(all, formKey);
    if (current) return out('matched', { template: publicTemplate(current), method: 'form_no' });
    return out('unmatched', { reason: `Form ${text} is not active.` });
  }

  // 2. Exact form name.
  const nameKey = normalizeText(text);
  const names = (t) => [
    normalizeText(String(t.component_type || '').replace(/_/g, ' ')),
    normalizeText(t.title),
    normalizeText(formLabel(t)),
    normalizeText(formLabel(t).replace(/\([^)]*\)/g, ' ')),
  ];
  const byName = new Map();
  for (const t of active) {
    if (names(t).includes(nameKey)) {
      const prev = byName.get(t.form_no);
      byName.set(t.form_no, prev ? newestRevision([prev, t]) : t);
    }
  }
  if (byName.size === 1) return out('matched', { template: publicTemplate([...byName.values()][0]), method: 'name' });
  if (byName.size > 1) {
    const list = [...byName.values()].sort((a, b) => String(a.form_no).localeCompare(String(b.form_no)));
    return out('ambiguous', { candidates: cand(list), reason: `“${text}” is the name of more than one active form (${list.map(t => t.form_no).join(', ')}).` });
  }

  // 3. Abbreviations, synonyms and whole words.
  const r = classify({ description: text, templates: all });
  if (r.status === 'matched') return out('matched', { template: r.template, method: 'synonym' });
  if (r.reason === 'no_match') {
    return out('unmatched', { reason: `No active inspection form matches “${text}”.` });
  }
  if (r.candidates.length === 0) {
    return out('unmatched', { reason: `${r.message} Choose a form for this part, or inspect it as Miscellaneous.` });
  }
  const named = joinLabels(r.mentions.map(m => m.label));
  const noForm = r.mentions.filter(m => m.kind === 'unsupported').map(m => m.label);
  const withForm = r.mentions.filter(m => m.kind !== 'unsupported').map(m => m.label);
  const why = {
    unsupported_component: `“${text}” names ${joinLabels(noForm)}, which ${noForm.length > 1 ? 'have' : 'has'} no dedicated inspection form${withForm.length ? `, and ${joinLabels(withForm)}` : ''}.`,
    generic_term: `“${text}” on its own does not identify one form.`,
    multiple_types: `“${text}” names more than one component (${named}).`,
    multiple_forms: `More than one active form exists for “${text}”.`,
  }[r.reason] || `“${text}” does not identify one form. ${r.message}`;
  return out('ambiguous', {
    candidates: r.candidates.map(c => ({ form_no: c.form_no, label: c.label })),
    reason: `${why} Possible forms: ${r.candidates.map(c => `${c.form_no} ${c.label}`).join(', ')}.`,
  });
}

module.exports = {
  MISC_FORM_NO,
  WORD_SYNONYMS,
  FORM_TERMS,
  GENERIC_TERMS,
  UNSUPPORTED_TERMS,
  normalizeText,
  partNumberKey,
  formLabel,
  isMisc,
  isActive,
  newestRevision,
  activeTemplateForForm,
  buildVocabulary,
  findMentions,
  classify,
  classifyProductType,
  publicTemplate,
};
