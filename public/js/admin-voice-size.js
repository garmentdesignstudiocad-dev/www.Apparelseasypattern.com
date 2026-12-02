(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.AEPVoiceSize = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function cleanToken(val) {
    return String(val || '').trim().replace(/[.,;!?]+$/g, '').trim();
  }

  function normalizeAlpha(val) {
    const t = cleanToken(val).replace(/\s+/g, ' ');
    return /^[a-zA-Z0-9 ._-]{1,30}$/.test(t) ? t.toUpperCase() : '';
  }

  function normalizeNumeric(val) {
    const t = cleanToken(val);
    return /^[a-zA-Z0-9 ._-]{1,20}$/.test(t) ? t : '';
  }

  function parseVoiceCommand(rawTranscript) {
    const transcript = String(rawTranscript || '').trim();
    if (!transcript || transcript.length > 240) {
      return { recognized: false, transcript, error: 'Speak a short size command such as "Add size 5XL, numeric 52".' };
    }
    const normalized = transcript.replace(/\s+/g, ' ');

    if (/^(?:show|list|view)\s+(?:available\s+)?sizes?\.?$/i.test(normalized)) {
      return { recognized: true, action: 'list', transcript, summary: 'Show all currently configured sizes in the draft table.' };
    }

    let match = normalized.match(/^add\s+size\s+([a-z0-9 .-]+?)(?:\s*,?\s*numeric(?:\s+size|\s+identifier)?\s+([a-z0-9 .-]+))?\.?$/i);
    if (match) {
      const alpha = normalizeAlpha(match[1]);
      const numeric = match[2] ? normalizeNumeric(match[2]) : '';
      if (!alpha) return { recognized: false, transcript, error: 'Could not determine a valid size label.' };
      return {
        recognized: true,
        action: 'add',
        alpha,
        numeric,
        transcript,
        summary: `Add / enable size ${alpha}${numeric ? ' (numeric ' + numeric + ')' : ''} in draft.`
      };
    }

    match = normalized.match(/^(?:change|update|set)\s+(?:the\s+)?numeric(?:\s+size|\s+identifier)?\s+(?:for|of)\s+(?:size\s+)?([a-z0-9 .-]+?)\s+(?:to\s+)?([a-z0-9 .-]+)\.?$/i)
      || normalized.match(/^(?:change|update|set)\s+(?:size\s+)?([a-z0-9 .-]+?)\s+numeric(?:\s+size|\s+identifier)?\s+(?:to\s+)?([a-z0-9 .-]+)\.?$/i);
    if (match) {
      const alpha = normalizeAlpha(match[1]);
      const numeric = normalizeNumeric(match[2]);
      if (!alpha || !numeric) return { recognized: false, transcript, error: 'Specify both the target size label and new numeric identifier.' };
      return {
        recognized: true,
        action: 'update_numeric',
        alpha,
        numeric,
        transcript,
        summary: `Change size ${alpha} numeric identifier to ${numeric} in draft.`
      };
    }

    match = normalized.match(/^(?:disable|turn\s+off|hide)\s+size\s+([a-z0-9 .-]+)\.?$/i);
    if (match) {
      const alpha = normalizeAlpha(match[1]);
      if (!alpha) return { recognized: false, transcript, error: 'Specify which size to disable.' };
      return {
        recognized: true,
        action: 'disable',
        alpha,
        transcript,
        summary: `Disable size ${alpha} (remains in draft/history; hidden from storefront) after confirmation.`
      };
    }

    match = normalized.match(/^(?:enable|turn\s+on|show)\s+size\s+([a-z0-9 .-]+)\.?$/i);
    if (match) {
      const alpha = normalizeAlpha(match[1]);
      if (!alpha) return { recognized: false, transcript, error: 'Specify which size to enable.' };
      return {
        recognized: true,
        action: 'enable',
        alpha,
        transcript,
        summary: `Enable size ${alpha} in draft.`
      };
    }

    match = normalized.match(/^(?:remove|delete)\s+size\s+([a-z0-9 .-]+)\.?$/i);
    if (match) {
      const alpha = normalizeAlpha(match[1]);
      if (!alpha) return { recognized: false, transcript, error: 'Specify which unused size to remove.' };
      return {
        recognized: true,
        action: 'remove',
        alpha,
        transcript,
        summary: `Remove unused size ${alpha} from draft (blocked if used by existing orders or files).`
      };
    }

    return {
      recognized: false,
      transcript,
      error: 'Unsupported command. Use: "Add size 5XL, numeric 52", "Change XL numeric size to 44", "Disable size 7XL", "Enable size 5XL", or "Show available sizes".'
    };
  }

  return { parseVoiceCommand };
}));
