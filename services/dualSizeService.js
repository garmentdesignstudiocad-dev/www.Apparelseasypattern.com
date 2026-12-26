'use strict';

/**
 * Product-Specific Dual Sizing System for Apparel Easy Patterns
 * Supports Admin-configured product size_configs as well as owner-approved shirt defaults (XS–7XL).
 */

const SHIRT_DUAL_SIZES = [
  { alpha: 'XS', numeric: '38', display: 'XS (38)', canonical: 'XS', aliases: ['38'] },
  { alpha: 'S', numeric: '39', display: 'S (39)', canonical: 'S', aliases: ['39'] },
  { alpha: 'M', numeric: '40', display: 'M (40)', canonical: 'M', aliases: ['40'] },
  { alpha: 'L', numeric: '42', display: 'L (42)', canonical: 'L', aliases: ['42'] },
  { alpha: 'XL', numeric: '44', display: 'XL (44)', canonical: 'XL', aliases: ['44'] },
  { alpha: '2XL', numeric: '46', display: '2XL (46)', canonical: '2XL', aliases: ['XXL', '2XL / XXL', '2XL/XXL', '46'] },
  { alpha: '3XL', numeric: '48', display: '3XL (48)', canonical: '3XL', aliases: ['48'] },
  { alpha: '4XL', numeric: '50', display: '4XL (50)', canonical: '4XL', aliases: ['50'] },
  { alpha: '5XL', numeric: '52', display: '5XL (52)', canonical: '5XL', aliases: ['52'] },
  { alpha: '6XL', numeric: '54', display: '6XL (54)', canonical: '6XL', aliases: ['54'] },
  { alpha: '7XL', numeric: '56', display: '7XL (56)', canonical: '7XL', aliases: ['56'] }
];

const ALL_SHIRT_CANONICAL_SIZES = SHIRT_DUAL_SIZES.map(s => s.canonical);

const EXTENDED_ALPHA_LIST = Object.freeze(['8XL', '9XL', '10XL', '11XL', '12XL']);
const STANDARD_PRICING_SIZES = new Set(['xs', 's', 'm', 'l', 'xl', '2xl', 'xxl', '38', '39', '40', '42', '44', '46']);
const EXTENDED_PRICING_SIZES = new Set(['3xl', '4xl', '5xl', '6xl', '7xl', '8xl', '9xl', '10xl', '11xl', '12xl', '48', '50', '52', '54', '56']);

function isExtendedSize(size, product) {
  const canon = canonicalSize(size, product);
  const key = commercialVariantKey(canon || size);
  if (EXTENDED_PRICING_SIZES.has(key)) return true;
  if (STANDARD_PRICING_SIZES.has(key)) return false;
  const match = /^(\d{1,2})xl$/i.exec(key);
  return Boolean(match && Number(match[1]) >= 3);
}

const DEFAULT_ALPHA_NUMERIC_MAP = Object.freeze(
  SHIRT_DUAL_SIZES.reduce((acc, entry) => {
    acc[entry.alpha.toLowerCase()] = entry.numeric;
    for (const alias of entry.aliases) {
      if (alias.toLowerCase() !== entry.numeric.toLowerCase()) {
        acc[alias.toLowerCase()] = entry.numeric;
      }
    }
    return acc;
  }, {})
);

function defaultNumericForAlpha(alpha) {
  return DEFAULT_ALPHA_NUMERIC_MAP[normalizeInput(alpha).toLowerCase()] || '';
}

function commercialVariantKey(label) {
  const clean = normalizeInput(label).toLowerCase();
  if (clean === 'xxl' || clean === '2xl / xxl' || clean === '2xl/xxl') return '2xl';
  return clean;
}

function isShirt(product) {
  if (!product) return false;
  const type = String(product.product_type || '').toLowerCase().trim();
  if (type) return /\bshirts?\b/.test(type);
  const cat = String(product.category || '').toLowerCase();
  const name = String(product.name || product.product_name || '').toLowerCase();
  const slug = String(product.slug || '').toLowerCase();
  return /^(?:mens-|womens-)?shirts?$/.test(cat) || /\bshirt\b/.test(name) || /(?:^|-)shirt(?:-|$)/.test(slug) || product.dual_sizing_enabled === true;
}

function normalizeInput(val) {
  return String(val || '').trim();
}

function formatEntryDisplay(alpha, numeric) {
  const a = normalizeInput(alpha);
  const n = normalizeInput(numeric);
  if (a && n && a.toLowerCase() !== n.toLowerCase()) return `${a} (${n})`;
  return a || n;
}

function hasExplicitConfigs(product) {
  return Boolean(product && Array.isArray(product.size_configs) && product.size_configs.length > 0);
}

function normalizedConfigs(product) {
  if (!hasExplicitConfigs(product)) return [];
  return [...product.size_configs]
    .map((row, idx) => {
      const alpha = normalizeInput(row.alpha);
      const numeric = normalizeInput(row.numeric);
      const aliases = Array.isArray(row.aliases)
        ? row.aliases.map(a => normalizeInput(a)).filter(Boolean)
        : [];
      return {
        alpha,
        numeric,
        canonical: alpha,
        display: formatEntryDisplay(alpha, numeric),
        aliases,
        order: Number.isFinite(Number(row.order)) ? Number(row.order) : idx + 1,
        enabled: row.enabled !== false
      };
    })
    .filter(row => Boolean(row.alpha))
    .sort((a, b) => a.order - b.order);
}

function findShirtEntry(rawSize) {
  const clean = normalizeInput(rawSize).toLowerCase();
  if (!clean) return null;
  return SHIRT_DUAL_SIZES.find(entry => {
    if (entry.alpha.toLowerCase() === clean) return true;
    if (entry.numeric.toLowerCase() === clean) return true;
    if (entry.display.toLowerCase() === clean) return true;
    if (entry.aliases.some(a => a.toLowerCase() === clean)) return true;
    if (`${entry.alpha}(${entry.numeric})`.toLowerCase() === clean.replace(/\s+/g, '')) return true;
    return false;
  }) || null;
}

function findConfigEntry(rawSize, configs) {
  const clean = normalizeInput(rawSize).toLowerCase();
  if (!clean) return null;
  const cleanVariant = commercialVariantKey(clean);
  return configs.find(entry => {
    const alphaLower = entry.alpha.toLowerCase();
    if (alphaLower === clean) return true;
    if (entry.numeric && entry.numeric.toLowerCase() === clean) return true;
    if (entry.display.toLowerCase() === clean) return true;
    if (entry.aliases.some(a => a.toLowerCase() === clean)) return true;
    if (entry.numeric && `${entry.alpha}(${entry.numeric})`.toLowerCase() === clean.replace(/\s+/g, '')) return true;
    if (cleanVariant === '2xl' && commercialVariantKey(alphaLower) === '2xl') return true;
    return false;
  }) || null;
}

function findSizeEntry(rawSize, product) {
  if (hasExplicitConfigs(product)) {
    return findConfigEntry(rawSize, normalizedConfigs(product));
  }
  if (!product || isShirt(product)) {
    return findShirtEntry(rawSize);
  }
  return null;
}

function getSizeConfigs(product) {
  if (hasExplicitConfigs(product)) {
    return normalizedConfigs(product);
  }
  if (isShirt(product)) {
    const avail = Array.isArray(product?.available_sizes) ? product.available_sizes : [];
    const availCanonical = avail.map(s => canonicalSize(s, product).toLowerCase());
    const savedEmptyShirt = Boolean(product && product._id && Array.isArray(product.available_sizes) && availCanonical.length === 0);
    return SHIRT_DUAL_SIZES.map((entry, idx) => ({
      alpha: entry.canonical,
      numeric: entry.numeric,
      canonical: entry.canonical,
      display: entry.display,
      aliases: entry.aliases.filter(a => a !== entry.numeric),
      order: idx + 1,
      enabled: !savedEmptyShirt && (availCanonical.length === 0 || availCanonical.includes(entry.canonical.toLowerCase()))
    }));
  }
  return (product?.available_sizes || []).map((size, idx) => ({
    alpha: normalizeInput(size),
    numeric: '',
    canonical: normalizeInput(size),
    display: normalizeInput(size),
    aliases: [],
    order: idx + 1,
    enabled: true
  })).filter(row => Boolean(row.alpha));
}

function displaySize(size, product) {
  if (!size) return '';
  if (product?.size_labels && typeof product.size_labels === 'object' && product.size_labels[size]) {
    return String(product.size_labels[size]);
  }
  if (hasExplicitConfigs(product)) {
    const entry = findConfigEntry(size, normalizedConfigs(product));
    return entry ? entry.display : String(size);
  }
  if (product && !isShirt(product)) return String(size);
  const entry = findShirtEntry(size);
  return entry ? entry.display : String(size);
}

function canonicalSize(size, product) {
  if (!size) return '';
  if (hasExplicitConfigs(product)) {
    const entry = findConfigEntry(size, normalizedConfigs(product));
    return entry ? entry.canonical : String(size).trim();
  }
  if (product && !isShirt(product)) return String(size).trim();
  const entry = findShirtEntry(size);
  return entry ? entry.canonical : String(size).trim();
}

function numericDxfSize(size, product) {
  if (!size) return '';
  if (hasExplicitConfigs(product)) {
    const entry = findConfigEntry(size, normalizedConfigs(product));
    return entry && entry.numeric ? entry.numeric : (entry ? entry.canonical : String(size).trim());
  }
  if (product && !isShirt(product)) return String(size).trim();
  const entry = findShirtEntry(size);
  return entry ? entry.numeric : String(size).trim();
}

function canonicalizeSizes(sizes, product) {
  if (!Array.isArray(sizes)) return [];
  const result = [];
  const seen = new Set();
  for (const s of sizes) {
    const c = canonicalSize(s, product);
    if (c && !seen.has(c.toLowerCase())) {
      seen.add(c.toLowerCase());
      result.push(c);
    }
  }
  return result;
}

function isSizeMatch(entrySize, commercialSize, format, product) {
  const normEntry = normalizeInput(entrySize);
  const normComm = normalizeInput(commercialSize);
  if (!normEntry || !normComm) return false;

  if (normEntry.toLowerCase() === normComm.toLowerCase()) return true;

  if (hasExplicitConfigs(product)) {
    const configs = normalizedConfigs(product);
    const commEntry = findConfigEntry(normComm, configs);
    if (!commEntry) return false;
    const fileEntry = findConfigEntry(normEntry, configs);
    if (fileEntry && fileEntry.canonical.toLowerCase() === commEntry.canonical.toLowerCase()) {
      return true;
    }
    if (commEntry.numeric && (format === 'dxf' || !format)) {
      if (normEntry.toLowerCase() === commEntry.numeric.toLowerCase()) return true;
    }
    if (commEntry.aliases.some(a => a.toLowerCase() === normEntry.toLowerCase())) {
      return true;
    }
    return false;
  }

  if (product && !isShirt(product)) {
    return false;
  }

  const commEntry = findShirtEntry(normComm);
  if (!commEntry) return false;

  const fileEntry = findShirtEntry(normEntry);
  if (fileEntry && fileEntry.canonical === commEntry.canonical) {
    return true;
  }

  if (format === 'dxf' || !format) {
    if (normEntry === commEntry.numeric) return true;
  }

  if (commEntry.aliases.some(a => a.toLowerCase() === normEntry.toLowerCase())) {
    return true;
  }

  return false;
}

function isValidSizeForProduct(size, availableSizes, product) {
  if (!size) return false;
  const avail = Array.isArray(availableSizes) ? availableSizes : [];
  if (avail.includes(size)) return true;
  if (!hasExplicitConfigs(product) && !isShirt(product)) return false;

  const canon = canonicalSize(size, product);
  return avail.some(a => canonicalSize(a, product) === canon);
}

function parseSizeConfigs(rawInput) {
  let rows = rawInput;
  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed) return { size_configs: [], available_sizes: [] };
    try {
      rows = JSON.parse(trimmed);
    } catch {
      throw new Error('Invalid size configuration payload.');
    }
  }
  if (!Array.isArray(rows) || rows.length > 100) {
    throw new Error('Check product size configurations (maximum 100 sizes).');
  }
  const seenAlpha = new Set();
  const seenNumeric = new Set();
  const seenAliases = new Set();
  const parsed = [];

  rows.forEach((row, idx) => {
    if (!row || typeof row !== 'object') throw new Error('Invalid size entry.');
    const alpha = normalizeInput(row.alpha);
    if (!alpha || !/^[a-zA-Z0-9 ._/-]{1,40}$/.test(alpha)) {
      throw new Error('Each size must have a valid alphanumeric label (1-40 characters).');
    }
    const alphaKey = commercialVariantKey(alpha);
    if (seenAlpha.has(alphaKey)) {
      throw new Error(`Duplicate size label "${alpha}" is not allowed.`);
    }
    seenAlpha.add(alphaKey);

    const numeric = normalizeInput(row.numeric);
    if (numeric && !/^[a-zA-Z0-9 ._-]{1,40}$/.test(numeric)) {
      throw new Error(`Invalid numeric size identifier "${numeric}" for ${alpha}.`);
    }
    if (numeric) {
      const numKey = numeric.toLowerCase();
      if (seenNumeric.has(numKey)) {
        throw new Error(`Duplicate numeric identifier "${numeric}" across sizes is not allowed.`);
      }
      seenNumeric.add(numKey);
    }

    const rawAliases = Array.isArray(row.aliases)
      ? row.aliases
      : typeof row.aliases === 'string'
        ? row.aliases.split(',')
        : [];
    const aliases = [...new Set(rawAliases.map(a => normalizeInput(a)).filter(a => a && a.toLowerCase() !== alpha.toLowerCase()))];
    for (const alias of aliases) {
      if (!/^[a-zA-Z0-9 ._/-]{1,40}$/.test(alias)) {
        throw new Error(`Invalid alias "${alias}" for size ${alpha}.`);
      }
      const aKey = alias.toLowerCase();
      if ((seenAlpha.has(aKey) && commercialVariantKey(aKey) !== alphaKey) || seenAliases.has(aKey)) {
        throw new Error(`Size alias "${alias}" collides with another size.`);
      }
      seenAliases.add(aKey);
    }

    const orderNum = Number(row.order);
    const order = Number.isFinite(orderNum) ? Math.round(orderNum) : idx + 1;
    const enabled = row.enabled !== false && row.enabled !== 'false' && row.enabled !== 0 && row.enabled !== '0';

    parsed.push({ alpha, numeric, aliases, order, enabled });
  });

  // Ensure aliases do not collide with any alpha label declared later in the list.
  for (const row of parsed) {
    const rowVariant = commercialVariantKey(row.alpha);
    for (const alias of row.aliases) {
      const aliasVariant = commercialVariantKey(alias);
      if (seenAlpha.has(aliasVariant) && aliasVariant !== rowVariant) {
        throw new Error(`Size alias "${alias}" collides with an existing size label.`);
      }
    }
  }

  parsed.sort((a, b) => a.order - b.order);
  const available_sizes = parsed.filter(r => r.enabled).map(r => r.alpha);
  return { size_configs: parsed, available_sizes };
}

function snapshotSizeLabels(product, sizes = []) {
  const out = {};
  for (const s of sizes) {
    if (typeof s === 'string' && s.trim()) {
      const canon = canonicalSize(s, product);
      out[canon] = displaySize(canon, product);
    }
  }
  return out;
}

module.exports = {
  SHIRT_DUAL_SIZES,
  ALL_SHIRT_CANONICAL_SIZES,
  EXTENDED_ALPHA_LIST,
  isExtendedSize,
  DEFAULT_ALPHA_NUMERIC_MAP,
  defaultNumericForAlpha,
  commercialVariantKey,
  isShirt,
  hasExplicitConfigs,
  findShirtEntry,
  findSizeEntry,
  getSizeConfigs,
  displaySize,
  canonicalSize,
  numericDxfSize,
  canonicalizeSizes,
  isSizeMatch,
  isValidSizeForProduct,
  parseSizeConfigs,
  snapshotSizeLabels
};
